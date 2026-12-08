/**
 * Phase 0 Payload-First Security Test Specification
 * Verifies the "Dirty Dozen" adversarial payloads against the Wedding Album ruleset invariants.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  collection: string;
  operation: 'create' | 'update' | 'delete' | 'get' | 'list';
  expected: 'PERMISSION_DENIED';
  rationale: string;
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Direct Guest Photo Delete',
    collection: 'photos/{photoId}',
    operation: 'delete',
    expected: 'PERMISSION_DENIED',
    rationale: 'Only isAdmin() may delete photos; even the original uploader is denied.',
  },
  {
    id: 2,
    name: 'Shadow Field Injection on Photo Create',
    collection: 'photos/{photoId}',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'isValidPhoto enforces keys().hasOnly(...) and rejects unknown fields.',
  },
  {
    id: 3,
    name: 'Uploader Identity Spoofing',
    collection: 'photos/{photoId}',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'incoming().uploaderUid must match request.auth.uid.',
  },
  {
    id: 4,
    name: 'Unverified Email Admin Spoof',
    collection: 'photos/{photoId}',
    operation: 'delete',
    expected: 'PERMISSION_DENIED',
    rationale: 'isAdmin() requires request.auth.token.email_verified == true.',
  },
  {
    id: 5,
    name: 'Direct Removal Status Bypass',
    collection: 'photos/{photoId}',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    rationale: 'Transitioning status to removal_requested requires existsAfter on removalRequests.',
  },
  {
    id: 6,
    name: 'Third-Party Removal Request Spoof',
    collection: 'removalRequests/{requestId}',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'Only the photo uploader may create a removal request for their photo.',
  },
  {
    id: 7,
    name: 'Orphaned Comment Creation',
    collection: 'photos/{photoId}/comments/{commentId}',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'Parent photo must exist and belong to elena-marcus-2026.',
  },
  {
    id: 8,
    name: 'Comment Count Tampering',
    collection: 'photos/{photoId}',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    rationale: 'commentCount may only increment by 1 paired with existsAfter on lastCommentId.',
  },
  {
    id: 9,
    name: 'Self-Assigned Admin Escalation',
    collection: 'admins/{adminUid}',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'Only an existing verified admin can write to /admins.',
  },
  {
    id: 10,
    name: 'PII Scraping on Admins',
    collection: 'admins/{adminUid}',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
    rationale: 'Listing /admins is strictly restricted to isAdmin().',
  },
  {
    id: 11,
    name: 'Oversized Caption / ID Poisoning',
    collection: 'photos/{photoId}',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    rationale: 'isValidId enforces <=128 chars and caption enforces <=400 chars.',
  },
  {
    id: 12,
    name: 'Blanket List on Removal Requests',
    collection: 'removalRequests',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
    rationale: 'Non-admin list queries must filter by requestedByUid == request.auth.uid.',
  },
];
