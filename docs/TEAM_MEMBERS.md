# Team members, invitations and seats (AHM-226)

Who can open a store, in which role, and how many people the plan allows. Roles and what each may do are in
[ROLES_AND_CAPABILITIES.md](ROLES_AND_CAPABILITIES.md); the seat policy is AHM-85.

## How people get onto a store

Metrico signs people in through Shopify. Shopify says who the **account owner** is; that person is always the Owner.
Everyone else has the role an Owner or Admin gave them in Metrico, and is an **Analyst** until someone chooses otherwise.
A refresh never undoes a role someone chose.

An invitation is an email address plus a role (Admin, Analyst or Viewer; nobody is invited as Owner). The email links to the
app inside Shopify Admin. When the person opens the store **with the same address and Shopify reports it as verified**, the
invitation becomes a membership with the invited role, and the seat the invitation held becomes the member's seat. An
unverified address never claims an invitation.

Staff nobody invited can still open the store from Shopify Admin and become Analysts. Their seats count, but sign-in is not
blocked when the plan is full (see "Decisions to confirm").

## Seats

| Plan | Seats |
| --- | --- |
| Essentials | 3 |
| Pro | 10 |

The limit is `entitlements.maxSeats` on the billing response. A seat is taken by the Owner, each active member and each
pending (unexpired) invitation. Cancelled, expired and accepted invitations release or convert their seat. Disabled members
keep their record and take no seat. When no seat is free an invitation is refused with `409 SEAT_LIMIT_REACHED` and a message
naming the options: remove someone, cancel an invitation, or upgrade. Seat-changing requests are serialised per store, so
two requests cannot both take the last seat.

## Removing someone

`DELETE /team/members/:userId` disables the membership. It does not delete it, so a fresh Shopify sign-in cannot bring the
person back. Effects, all in one transaction:

- the next request from that person is refused (`403 MEMBER_DISABLED`); it is checked on every request, not at token issue;
- their AI-client tokens and unused authorization codes are revoked, and the AI endpoint checks membership on every call;
- their legacy refresh sessions are revoked when they have no other active store;
- their seat is free again.

The Shopify account owner cannot be removed or demoted. Nobody can remove or change themselves. Only the Owner makes,
changes or removes Admins (`manageAdmins`); Admins look after Analysts and Viewers.

## After a downgrade

`POST /team/seats { keepUserIds }` (Owner only, `manageSeats`). People not chosen are disabled with reason `SEAT_LIMIT`
(not deleted), and pending invitations are revoked, oldest kept first, until what is left fits.

## API

All under `/v1/stores/:storeId`.

| Method and path | Who | What |
| --- | --- | --- |
| `GET /members` | any member | `{ members: [{ userId, name, email, role }] }`, active people only |
| `GET /team` | `manageTeam` | `{ members, invitations, seats }`; members include `status`, `disabledReason`, `lastSeenAt`, `joinedAt` |
| `POST /team/invitations` `{ email, role }` | `manageTeam` | create and email; `201 { invitation, emailSent }` |
| `POST /team/invitations/:id/resend` | `manageTeam` | new expiry; at most once a minute |
| `DELETE /team/invitations/:id` | `manageTeam` | cancel, frees the seat |
| `PATCH /team/members/:userId` `{ role }` | `manageTeam` | change role |
| `DELETE /team/members/:userId` | `manageTeam` | remove, as above |
| `POST /team/members/:userId/restore` `{ role? }` | `manageTeam` | bring a removed person back; needs a free seat |
| `POST /team/seats` `{ keepUserIds }` | Owner | after a downgrade |

`emailSent: false` means the invitation exists and holds its seat but the email did not go out; resend it.
Invitations last 7 days. `name` and `email` come from what Shopify reports for the staff member and may be `null`.

## Decisions to confirm

1. **Sign-in is not blocked when the plan is full.** Staff who already open the store keep working; only new invitations are
   blocked. `seats.overLimit` tells the UI when a store has more people than its plan. Blocking uninvited staff at the limit
   would lock people out of stores that are already over; say if you want it.
2. Invitation acceptance relies on Shopify's verified email. The legacy account system has no accept-by-link flow; it is only a
   rollback path.
3. The migration `20261230000000_team_members` adds `StoreMembership.disabledAt/disabledReason`,
   `ShopifyUserIdentity.email/displayName` and `StoreInvitation`. Existing members get no values and are unaffected.
