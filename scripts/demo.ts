/**
 * Drives the real UI in an installed browser (Microsoft Edge by default), checks the main flows
 * and writes screenshots to docs/screenshots. Uses a throwaway database and storage folder.
 * Run: npm run build && npm run demo      (takes a bit over a minute: it waits for a link to expire)
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { createApp } from '../src/server/app.ts';
import { collections, connect } from '../src/server/db.ts';
import { DEMO_USERS, seedUsers } from '../src/server/seed.ts';
import { createStorage } from '../src/server/storage.ts';

const shots = path.resolve('docs/screenshots');
await mkdir(shots, { recursive: true });
const root = await mkdtemp(path.join(tmpdir(), 'ds-demo-'));
const { client, db } = await connect(process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017', `ds_demo_${Date.now()}`);
const storage = createStorage(root);
await storage.init();
const deps = { db: collections(db), storage, now: () => new Date(), secureCookies: false };
await seedUsers(deps.db);
const server = createApp(deps).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** A one-page PDF with correct cross-reference offsets. */
function samplePdf(text: string) {
  const stream = `BT /F1 28 Tf 60 740 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = body.length;
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return Buffer.from(`${body}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
}

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'msedge' });
const problems: string[] = [];
const newPage = async () => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    // Refused requests are expected in this walkthrough; anything else (CSP, React) is a problem.
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
  });
  return page;
};
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(shots, `${name}.png`) });
const step = (text: string) => console.log(`ok  ${text}`);
const signIn = async (page: Page, username: string) => {
  await page.goto(base);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password', { exact: true }).fill(DEMO_USERS.find((u) => u.username === username)!.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Documents' }).waitFor();
};
const chooseFile = async (page: Page, button: string, name: string, buffer: Buffer) => {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: button, exact: true }).click();
  await (await chooser).setFiles({ name, mimeType: 'application/octet-stream', buffer });
};
const row = (page: Page, name: string) => page.getByRole('row').filter({ hasText: name });
const panel = (page: Page) => page.getByRole('dialog');
const closePanel = (page: Page) => panel(page).getByRole('button', { name: 'Close' }).click();

try {
  const bob = await newPage();
  await bob.goto(base);
  await bob.getByRole('button', { name: 'Sign in' }).waitFor();
  const secretField = bob.getByLabel('Password', { exact: true });
  await secretField.fill('typed-secret');
  assert.equal(await secretField.getAttribute('type'), 'password');
  await bob.getByRole('button', { name: 'Show password' }).click();
  assert.equal(await secretField.getAttribute('type'), 'text');
  assert.equal(await secretField.inputValue(), 'typed-secret');
  await shot(bob, '01b-password-shown');
  await bob.getByRole('button', { name: 'Hide password' }).click();
  assert.equal(await secretField.getAttribute('type'), 'password');
  await secretField.fill('');
  step('show/hide password button');
  await shot(bob, '01-login');
  await signIn(bob, 'bob');
  await bob.getByText('No documents yet').waitFor();
  await shot(bob, '02-empty-state');

  await chooseFile(bob, 'Upload document', 'setup.exe', Buffer.from('MZ'));
  await bob.getByText('Only PDF, CSV and TXT files are allowed.').waitFor();
  await shot(bob, '03-rejected-type');
  await chooseFile(bob, 'Upload document', 'fake.pdf', Buffer.from('not a pdf'));
  await bob.getByText('This file is not a real PDF.', { exact: false }).waitFor();
  step('invalid files are rejected with a message (client and server)');

  for (const [name, content] of [
    ['quarterly-report.pdf', samplePdf('Quarterly report - confidential')],
    ['sales.csv', Buffer.from('region,units\nNorth,120\nSouth,95\n')],
    ['bob-private-notes.txt', Buffer.from('Only Bob should see this.\n')],
  ] as const) {
    await chooseFile(bob, 'Upload document', name, content);
    await row(bob, name).waitFor();
  }
  await shot(bob, '04-document-list');
  await bob.getByLabel('File type').selectOption('csv');
  await row(bob, 'quarterly-report.pdf').waitFor({ state: 'detached' });
  await bob.getByLabel('File type').selectOption('');
  await bob.getByLabel('Search by filename').fill('quarter');
  await row(bob, 'sales.csv').waitFor({ state: 'detached' });
  await bob.reload();
  await row(bob, 'quarterly-report.pdf').waitFor();
  assert.equal(await bob.getByLabel('Search by filename').inputValue(), 'quarter');
  await bob.getByLabel('Search by filename').fill('');
  await row(bob, 'sales.csv').waitFor();
  step('upload, search, type filter, and state survives a refresh');

  await row(bob, 'quarterly-report.pdf').getByRole('button', { name: 'Details' }).click();
  await chooseFile(bob, 'Upload new version', 'report-final.pdf', samplePdf('Quarterly report - final'));
  await panel(bob).getByText('Version 2').waitFor();
  const download = bob.waitForEvent('download');
  await panel(bob).getByRole('listitem').filter({ hasText: 'Version 1' }).getByRole('button', { name: 'Download' }).click();
  assert.equal((await download).suggestedFilename(), 'quarterly-report-v1.pdf');
  await panel(bob).getByLabel('Share with').selectOption({ label: 'David (viewer)' });
  assert.equal(await panel(bob).locator('option[value="edit"]').isDisabled(), true);
  await panel(bob).getByRole('button', { name: 'Share', exact: true }).click();
  await panel(bob).getByRole('listitem').filter({ hasText: 'David' }).waitFor();
  await shot(bob, '05-versions-and-sharing');
  step('new version, earlier version download, share (editor cannot offer edit)');

  await panel(bob).getByLabel('Link lifetime').selectOption('1');
  await panel(bob).getByRole('button', { name: 'Create link' }).click();
  const url = await panel(bob).getByLabel('New link').inputValue();
  await panel(bob).getByRole('button', { name: 'End now' }).waitFor();
  await panel(bob).getByRole('button', { name: 'End now' }).scrollIntoViewIfNeeded();
  await shot(bob, '06-temporary-link');

  const guest = await newPage();
  await guest.goto(url);
  await guest.locator('.pages canvas').waitFor();
  await shot(guest, '07-link-view');
  assert.equal(await guest.getByRole('button').count(), 0);
  step('anonymous recipient sees the rendered document and no actions');

  const second = await newPage();
  await panel(bob).getByLabel('Link lifetime').selectOption('15');
  await panel(bob).getByRole('button', { name: 'Create link' }).click();
  await panel(bob).getByRole('button', { name: 'End now' }).nth(1).waitFor();
  await second.goto(await panel(bob).getByLabel('New link').inputValue());
  await second.locator('.pages canvas').waitFor();
  await panel(bob).getByRole('button', { name: 'End now' }).first().click(); // newest is listed first
  await second.getByRole('heading', { name: 'Link no longer available' }).waitFor({ timeout: 10_000 });
  assert.equal(await second.locator('canvas').count(), 0);
  await shot(second, '08-link-ended-early');
  step('ending a link early removes the document from an open screen');
  await closePanel(bob);

  const david = await newPage();
  await signIn(david, 'david');
  await row(david, 'quarterly-report.pdf').waitFor();
  assert.equal(await david.getByRole('row').count(), 2);
  assert.equal(await david.getByRole('button', { name: /Upload|Delete|Share/ }).count(), 0);
  await shot(david, '09-viewer-only-shared');
  const secret = await deps.db.documents.findOne({ filename: 'bob-private-notes.txt' });
  await david.goto(`${base}/?doc=${secret!._id}`);
  await panel(david).getByText('Not found.').waitFor();
  await shot(david, '10-access-restriction');
  await closePanel(david);
  step('viewer sees only shared documents; guessing an id gives Not found');

  // Done before the trash flow, which would end the link early.
  console.log('    waiting for the 1 minute link to expire…');
  await guest.getByRole('heading', { name: 'Link expired' }).waitFor({ timeout: 75_000 });
  assert.equal(await guest.locator('canvas').count(), 0);
  await shot(guest, '14-link-expired');
  step('a recipient who is already viewing loses access at expiry');

  await row(bob, 'quarterly-report.pdf').getByRole('button', { name: 'Delete' }).click();
  await row(bob, 'quarterly-report.pdf').getByRole('button', { name: 'Move to trash?' }).click();
  await row(bob, 'quarterly-report.pdf').waitFor({ state: 'detached' });
  await david.reload();
  await david.getByText('Deleted by Bob', { exact: false }).waitFor();
  await shot(david, '11-trash-tombstone');
  await bob.getByRole('button', { name: 'Trash', exact: true }).click();
  await row(bob, 'quarterly-report.pdf').waitFor();
  await shot(bob, '12-trash-owner');
  await row(bob, 'quarterly-report.pdf').getByRole('button', { name: 'Restore' }).click();
  await bob.getByText('Trash is empty').waitFor();
  await david.reload();
  await row(david, 'quarterly-report.pdf').getByRole('button', { name: 'Download' }).waitFor();
  await shot(david, '13-restored');
  step('trash, tombstone for grant holder, restore brings sharing back');

  const alice = await newPage();
  await signIn(alice, 'alice');
  await alice.getByRole('button', { name: 'Admin', exact: true }).click();
  await alice.getByLabel('New group name').fill('Finance');
  await alice.getByRole('button', { name: 'Create group' }).click();
  await alice.getByLabel('Add member to Finance').selectOption({ label: 'David' });
  await alice.getByRole('button', { name: 'Remove David from Finance' }).waitFor();
  await alice.getByLabel('Role of Bob').selectOption('viewer');
  await alice.waitForLoadState('networkidle');
  await shot(alice, '15-admin');
  await bob.getByRole('button', { name: 'Documents', exact: true }).click();
  await bob.getByRole('button', { name: 'Upload document' }).waitFor({ state: 'detached' });
  await shot(bob, '16-role-changed');
  step('groups managed; role change reaches a signed-in user on the next action');

  await bob.setViewportSize({ width: 390, height: 800 });
  await shot(bob, '17-mobile');
  assert.equal(await bob.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  step('no horizontal scrolling at phone width');

  assert.deepEqual(problems, [], 'browser console errors');
  console.log('All demo flows passed.');
} catch (error) {
  console.error('Browser problems seen:', problems);
  throw error;
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  await db.dropDatabase();
  await client.close();
  await rm(root, { recursive: true, force: true });
}
