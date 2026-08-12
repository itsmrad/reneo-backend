import { config } from "./src/config";
import { createApp } from "./src/app";
import { startEventDispatcher } from "./src/modules/events/dispatcher";

const app = await createApp();

app.listen(config.port, () => {
  console.info(`🛒 Reneo backend listening on http://localhost:${config.port}`);
  startEventDispatcher(5000);
});
