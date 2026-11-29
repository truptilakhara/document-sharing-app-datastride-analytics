export type Role = 'admin' | 'editor' | 'viewer';
export type GrantLevel = 'view' | 'edit';
export type PrincipalType = 'user' | 'group';
export type FileType = 'pdf' | 'csv' | 'txt';
export type DocAction =
  | 'see' | 'view' | 'upload_version' | 'share' | 'delete' | 'restore' | 'purge' | 'manage_links';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

export interface UserDto { id: string; username: string; displayName: string; role: Role }

export interface ActiveDocumentDto {
  id: string;
  trashed: false;
  filename: string;
  type: FileType;
  size: number;
  ownerName: string;
  createdAt: string;
  updatedAt: string;
  versionCount: number;
  permissions: DocAction[];
}

/** A trashed document as seen by its owner or an admin. */
export interface ManagedTrashDto extends Omit<ActiveDocumentDto, 'trashed'> {
  trashed: true;
  tombstone: false;
  deletedAt: string;
  deletedByName: string;
  purgeAt: string;
}

/** All that someone with only a view/edit grant may learn about a trashed document. */
export interface TombstoneDto {
  id: string;
  trashed: true;
  tombstone: true;
  filename: string;
  deletedAt: string;
  deletedByName: string;
}

export type DocumentDto = ActiveDocumentDto | ManagedTrashDto | TombstoneDto;

export interface VersionDto { n: number; size: number; originalName: string; uploadedByName: string; uploadedAt: string }
export interface GrantDto { principalType: PrincipalType; principalId: string; name: string; level: GrantLevel }

export type DocumentDetailDto =
  | (ActiveDocumentDto & { versions: VersionDto[]; grants: GrantDto[] | null })
  | (ManagedTrashDto & { versions: VersionDto[]; grants: GrantDto[] | null })
  | TombstoneDto;

export interface DocumentListDto { items: DocumentDto[]; total: number; page: number; pageSize: number }

export interface LinkDto { id: string; createdByName: string; createdAt: string; expiresAt: string; versionN: number; suspended: boolean }
export interface CreatedLinkDto extends LinkDto { path: string }

export interface PublicLinkDto { filename: string; type: FileType; size: number; expiresAt: string; serverTime: string }

export interface GroupDto { id: string; name: string; members: UserDto[] }
export interface DirectoryDto {
  users: { id: string; displayName: string; role: Role }[];
  groups: { id: string; name: string }[];
}
