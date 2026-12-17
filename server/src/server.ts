import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 4000);
// Local-first: only reachable from this machine.
createApp().listen(port, "127.0.0.1", () => {
  console.log(`Shopify Migration Manager API listening on http://127.0.0.1:${port}`);
});
