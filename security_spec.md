# CashLens AI Security Specification

## 1. Data Invariants
1. **User Isolation (PII Protection)**: A user document at `/users/{userId}` can only be read or written by the authenticated user whose `request.auth.uid == userId` and whose email is verified (`email_verified == true`). No cross-user reads or listing of `/users` is permitted.
2. **Business Ownership & Reserved IDs**: A `/businesses/{businessId}` document must always carry `ownerId == request.auth.uid` on creation, `ownerId` is immutable on update, and only the owner may read, list, update, or delete it. Reserved IDs (`demo-zaria-wholesale`, `local-preview-*`) cannot be written as registered Firestore businesses.
3. **Master Gate for Subcollections**: Every document in `transactions`, `receivables`, `payables`, `scenarios`, `importBatches`, and `reconciliations` under `/businesses/{businessId}` must belong to an existing parent business whose `ownerId == request.auth.uid`, and must store matching `businessId` and immutable `ownerId == request.auth.uid`.
4. **Demo vs Registered Separation**: Registered Firestore transactions strictly allow `source in ['manual', 'csv_import', 'excel_import']` and reject `source == 'demo'`.
5. **Strict Schema & Boundary Enforcement**: All writes must validate exact key sets (`hasAll` / `hasOnly` on create, `affectedKeys().hasOnly(...)` on update), strict types, positive finite transaction amounts, regex-validated IDs and dates, and bounded string lengths.
6. **Temporal Integrity**: `createdAt` and `updatedAt` must equal `request.time`, and `createdAt` is immutable on updates.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Write**: Create transaction without `request.auth`.
2. **Unverified Email Spoof**: Create business with `email_verified: false`.
3. **Identity Spoofing on Create**: Create transaction with `ownerId: "victim-uid"` while signed in as `"attacker-uid"`.
4. **Cross-Tenant Read**: Read `/businesses/other-biz` or `/businesses/other-biz/importBatches/b1` owned by another user.
5. **Blanket List Scraping**: List `/businesses` or `/businesses/{id}/transactions` without filtering by `ownerId == request.auth.uid`.
6. **Shadow / Ghost Field Injection**: Create transaction with an extra field `isAdminApproved: true`.
7. **ID Poisoning**: Create document with a 300-character ID or invalid characters (`../admin`).
8. **Immutable Field Tampering**: Update transaction attempting to change `ownerId`, `businessId`, or `createdAt`.
9. **Client Timestamp Forgery**: Create transaction with client-supplied `createdAt` not equal to `request.time`.
10. **Negative / Zero Amount Injection**: Create transaction with `amount: -50000` or `amount: 0`.
11. **Demo Record Mixing**: Create Firestore transaction with `source: "demo"` or under `/businesses/demo-zaria-wholesale`.
12. **Orphan / Cross-Business Subcollection Write**: Create transaction or `importBatch` under `/businesses/biz1/...` with `businessId: "biz2"` or nonexistent parent business.
