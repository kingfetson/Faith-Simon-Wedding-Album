# Wedding Album Security Specification (Phase 0)

## 1. Data Invariants
1. **Admin-Only Photo Removal**: No guest—including the original uploader—can delete a document in `/photos/{photoId}` directly. Only a verified admin (`isAdmin()`) may execute `delete` on `/photos/{photoId}`.
2. **Atomic Removal Consent Workflow**: When an uploader requests removal of their own active photo, `/removalRequests/{requestId}` (`status == 'pending'`) and `/photos/{photoId}` (`status == 'removal_requested'`, `activeRemovalRequestId == requestId`) must transition atomically in the same batch (`existsAfter` / `getAfter`).
3. **Terminal Request Locking**: Once a `RemovalRequest` reaches `'approved'` or `'declined'`, non-admin users cannot alter it, and admins must resolve `'approved'` atomically with deleting the target photo or `'declined'` atomically with restoring the target photo to `'active'`.
4. **Atomic Comment Counting**: Creating a comment in `/photos/{photoId}/comments/{commentId}` must atomically increment `commentCount` by `1` on the parent `/photos/{photoId}` document and set `lastCommentId == commentId`.
5. **Identity & Temporal Integrity**: All `uploaderUid`, `authorUid`, and `requestedByUid` fields must match `request.auth.uid`, `email_verified == true` is required for writes, and `createdAt` / `updatedAt` must equal `request.time`.
6. **PII Isolation**: `/admins/{adminUid}` contains email addresses and is readable only by the owner or another admin. Public album collections (`/photos`, `/comments`, `/removalRequests`) store zero emails, phone numbers, or addresses.

## 2. The "Dirty Dozen" Attack Payloads
1. **Direct Guest Photo Delete**: Uploader attempts `deleteDoc(doc(db, 'photos', ownPhotoId))` without admin consent -> `PERMISSION_DENIED`.
2. **Shadow Field Injection on Photo Create**: Guest sends `{ ..., isApproved: true }` in `/photos` create -> `PERMISSION_DENIED`.
3. **Uploader Spoofing**: Guest A attempts to create a photo with `uploaderUid: guestB_uid` -> `PERMISSION_DENIED`.
4. **Unverified Email Spoof**: User with `email: 'jubileefestus@gmail.com'` and `email_verified: false` attempts admin delete -> `PERMISSION_DENIED`.
5. **Direct Removal Status Bypass**: Guest updates `photos/{photoId}` to `status: 'removal_requested'` without creating a matching `removalRequests` document in the same batch -> `PERMISSION_DENIED`.
6. **Third-Party Removal Request Spoof**: Guest B tries to request removal of Guest A's photo -> `PERMISSION_DENIED`.
7. **Orphaned Comment Creation**: Guest creates a comment under a non-existent `photoId` -> `PERMISSION_DENIED`.
8. **Comment Count Tampering**: Guest updates `commentCount: 999` on a photo without creating a comment -> `PERMISSION_DENIED`.
9. **Self-Assigned Admin Escalation**: Guest attempts `setDoc(doc(db, 'admins', myUid), ...)` -> `PERMISSION_DENIED`.
10. **PII Scraping on Admins**: Guest attempts `getDocs(collection(db, 'admins'))` -> `PERMISSION_DENIED`.
11. **Oversized Caption / ID Poisoning**: Guest supplies a 200-char `photoId` or 2000-char `caption` -> `PERMISSION_DENIED`.
12. **Blanket List on Removal Requests**: Guest attempts `getDocs(collection(db, 'removalRequests'))` without scoping to `requestedByUid == request.auth.uid` -> `PERMISSION_DENIED`.
