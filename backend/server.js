import "dotenv/config";
import { startTelemetrySdk } from "./config/otel.js";
import app from "./app.js";

startTelemetrySdk();

const port = process.env.PORT || 5000;

app.listen(port, () => {
  console.log(`CHA-BAGAN API running at http://localhost:${port}`);
});
