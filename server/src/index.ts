import { createApp } from "./app.ts";

const port = Number(process.env.PORT ?? 4000);
createApp().listen(port, "0.0.0.0", () => {
  console.log(`SplitBill API listening on http://localhost:${port}`);
});
