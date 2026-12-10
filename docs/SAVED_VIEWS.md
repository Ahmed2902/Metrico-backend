# Saved views (AHM-216)

A saved view is a screen's filters under a name: the URL query of a page, stored so it can be reopened in one click. Views are
per store. Nothing about the numbers is stored, only the query, so a saved view always shows today's data.

Routes (all under `/v1/stores/:storeId/saved-views`, any member, active subscription):

| Method | Path | |
| --- | --- | --- |
| GET | `/?area=ADS` | Views the caller may see: all team views and the caller's own personal views. |
| POST | `/` | `{ name, area, visibility: PERSONAL or TEAM (default PERSONAL), params }` |
| GET | `/:viewId` | One view. |
| PATCH | `/:viewId` | `{ name?, params?, visibility? }` |
| DELETE | `/:viewId` | |

Each view returns `{ id, name, area, visibility, params, query, isMine, canEdit, canChangeVisibility, createdAt, updatedAt }`.
`query` is the ready-made query string (arrays repeat the key) so a screen can navigate with `?${query}`.

## Rules

- **Personal** views are visible to their owner only. Another member, an admin or the owner role gets 404 for them, the same as
  for a view that does not exist, so their existence is not revealed.
- **Team** views are visible to every member. Any member may create one.
- A team view is edited or deleted by its creator or an owner/admin. A personal view only by its creator.
- Only the creator changes who sees a view (personal to team and back).
- Names are 1 to 80 characters and unique per place, ignoring case: per person for personal views, per store for team views, per area.
  A repeated name returns 409 `SAVED_VIEW_NAME_TAKEN`.
- At most 100 views per place (409 `SAVED_VIEW_LIMIT`).
- `area` is one of: BUSINESS_PERFORMANCE, MONEY, ADS, CREATIVES, PRODUCTS, INVENTORY, ORDERS, CUSTOMERS, DELIVERY, REPORTS,
  DATA_QUALITY, ADVISOR, TRACKING.
- `params` is a flat object: keys like `days`, values a string (up to 200 characters), number, boolean, or a list of up to 25 of
  those. No nesting. At most 40 keys and 4 KB. A saved view cannot carry anything executable; the screen decides what each key means.

Deleting a store or a user deletes their views (cascade).
