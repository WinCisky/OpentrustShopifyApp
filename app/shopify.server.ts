import "@shopify/shopify-app-react-router/adapters/node";
import { ApiVersion, AppDistribution, shopifyApp } from "@shopify/shopify-app-react-router/server";
import { getDb } from "./db.server";
import { recordInstall } from "./models/stores.server";
import { sessionStorage } from "./session-storage.server";

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.October26,
  scopes: process.env.SCOPES?.split(","),
  appUrl: process.env.SHOPIFY_APP_URL || "",
  authPathPrefix: "/auth",
  sessionStorage,
  distribution: AppDistribution.AppStore,
  future: { expiringOfflineAccessTokens: true },
  hooks: {
    // Runs on install and every time Shopify issues a new token.
    afterAuth: async ({ session, admin }) => {
      try {
        const response = await admin.graphql(`#graphql
          query ShopInfo { shop { name email } }`);
        const { data } = await response.json();
        await recordInstall(getDb(), session.shop, data?.shop ?? {});
      } catch (error) {
        // The merchant can still use the app: the next token tries again.
        console.error(`[install] ${session.shop}:`, error);
      }
    },
  },
});

export default shopify;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const login = shopify.login;
