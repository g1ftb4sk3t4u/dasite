# INTEL FUSION on Cloudflare

The existing `g1ft-intel3000` Worker serves the Fusion frontend from the Intel Terminal source commit pinned in `.github/workflows/deploy-intel3000-frontend.yml`. The shared G1ftB0x router forwards the existing `/intel3000` mount to this Worker. Older Intel Terminal routes continue through their existing routes.

Fusion data is stored in the Worker’s `FusionStore` SQLite Durable Object. The Worker’s ten-minute Cron Trigger queues collection. Each alarm checks up to six due publishers, records health and backoff, then schedules the next batch. RIPE observations are public, passive measurements. The BGP snapshot covers AS26077 and the RPKI observation covers one reference prefix.

## Access

Set `FUSION_READ_TOKEN` and `FUSION_EDITOR_TOKEN` under the Worker’s production secrets. Supply independent random strings of at least 24 characters. The existing deployment workflow uses a separate, ephemeral read-only test credential and validates that anonymous API access is rejected. It publishes the credential’s digest and expiry as Worker variables and masks the token in GitHub Actions. The test credential expires after 30 minutes. Production credentials belong in the Worker’s secret store.

Use the editor token in the dashboard. Use the reader token with `Authorization: Bearer <token>` at `https://g1ftb0x.com/intel3000/api/fusion/v1/` for Tessera. The frontend uses the same routes and response format as the Intel Terminal integration. Configure each assistant separately.

For monitoring in Tessera's cloud browser, open INTEL FUSION there, take control for sign-in, and enter the reader token with **Remember read-only sign-in on this browser for 14 days** selected. Return control after the dashboard loads. The session cookie grants read-only access and expires after 14 days. The Lock button clears it from the current browser. Rotating the reader token invalidates remembered sessions.

## Release and rollback

- The deploy workflow records the active Worker version before updating it. The GitHub backup branch `backup/intel3000-before-fusion-2026-12-04` preserves the previous Worker configuration and workflow.
- The production checks cover the menu entry, protected API, PDF, existing Cyberdash and G1ftCh4t, plus a successful scheduled source check. Monitor workflow output for any failure.
- For rollback, select the prior Worker version recorded in the workflow artifact. If Cloudflare blocks that rollback because of the new Durable Object migration, deploy the pre-Fusion assets and routing with a compatibility export of `FusionStore`. Remove the Cron Trigger with the existing Worker deployment path and retain the Durable Object data for recovery. Restore the previous Intel frontend source ref while rolling back.
- When promoting subsequent Intel frontend updates, advance the pinned Intel Terminal source commit in a reviewed release.

Publisher reports, verified KEV entries, and claims are separate evidence states. Correlation uses published CVEs and de-duplicated reporting. Publisher diversity is exposed as metadata and does not establish independent confirmation by itself. Alerts use recent confirmed exploitation with confirmed ransomware use or qualifying structured severity. Dashboard notices appear in-app. The PDF uses a text-only layout with ASCII transliteration.
