import type { Config } from "@react-router/dev/config";

// Fly's proxy receives https and talks http to the app, so React Router sees two different origins
// and refuses every save unless the app's own address is listed here.
const { host } = new URL(process.env.SHOPIFY_APP_URL || "https://opentrust.fly.dev");

export default { allowedActionOrigins: [host] } satisfies Config;
