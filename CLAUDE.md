# ISEC Camera

Players' cameras for esports broadcasts, straight from their browser to the PD's, over WebRTC. The server only introduces them, and relays when it must. Read PRODUCT.md before changing what people see or read, and DESIGN.md before changing how it looks.

## Where things are
- `control/src`: the server. Node 22, TypeScript, Fastify, `node:sqlite`. `app.ts` puts it together, `routes/` has the pages and the API, `direct.ts` the signalling, `sweep.ts` what runs every second.
- `control/public`: the pages. Plain ES modules and CSS, no build step. Files named `*-core.js` have no DOM and are tested in Node.
- `deploy/` and `docker-compose.yml`: Caddy, nginx, the server and coturn. `hub/`: a Go prototype. `integration/isec`: the client for the ISEC admin.

## Checks
```sh
cd control && npm ci
npm run build && npm run check && npm test       # npx vitest run test/watch.test.ts for one file
deploy/updater.test.sh; deploy/backup.test.sh    # from the top folder
e2e/run.sh                                       # the whole stack in Docker with Chromium, about 5 minutes
```

## Rules
- Write the failing test first.
- **Whatever is merged into `main` installs itself on the live server.** Never merge without being asked to.
- Players' pages stay under 98 KiB and work on iOS 16.4. A test counts.
- No inline scripts or styles: the CSP blocks them. Put data on a page with `textContent`, never `innerHTML`.
- Links hold their token after `#`. It never goes into a path, a query or a log.
- Never use a real person's photo or video in a test.
- Comments and text on pages are short, in plain English. Say a thing once, and only if somebody needs it to act.
