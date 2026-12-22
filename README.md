# Shopping List

A simple, senior-friendly shared shopping list. No login: share a link.

- **All stores link** `#/b/<boardToken>`: every store heading together. Add, rename and delete stores, add items, cross them off, move items to another store, share the whole board or one store.
- **One store link** `#/s/<storeToken>`: just that store's list, still synced live with the board. Add, cross off, and move unfound items to another store on the same board.
- Large text and buttons, Text Size choice (Normal / Large / Extra Large), typing or **Speak** (browser speech recognition).
- Live updates through Supabase Realtime broadcast, plus refresh when the page wakes up and a gentle 15-second refresh.

No prices, packages or quantities: just item names.

## Stack (free)

- Vite + React + TypeScript static site on GitHub Pages.
- Supabase (Postgres + Realtime). The browser only calls token-checked database functions (`supabase/schema.sql`); tables are locked and cannot be listed.

## Develop

```bash
cp .env.example .env.local   # fill in the Supabase URL and publishable key
npm install
npm run dev
```
