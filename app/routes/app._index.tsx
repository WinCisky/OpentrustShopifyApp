import { useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getDb } from "../db.server";
import { getStorePage, parseSettings, saveSettings } from "../models/stores.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const store = await getStorePage(getDb(), session.shop);
  const block = `${process.env.SHOPIFY_API_KEY}/classic`;
  return {
    store,
    editorUrl: `https://${session.shop}/admin/themes/current/editor?template=index&addAppBlockId=${block}&target=newAppsSection`,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  // The store always comes from Shopify's signed token, never from the form.
  const { session } = await authenticate.admin(request);
  const { settings, errors, valid } = parseSettings(await request.formData());
  if (valid) await saveSettings(getDb(), session.shop, settings);
  return { saved: valid, errors };
};

export default function Home() {
  const { store, editorUrl } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const shopify = useAppBridge();
  const [form, setForm] = useState({
    shown_name: store.shown_name,
    shown_email: store.shown_email,
    shown_shop: store.shown_shop,
    review_delay_days: String(store.review_delay_days),
  });
  const errors = fetcher.data?.errors;

  useEffect(() => {
    if (fetcher.data?.saved) shopify.toast.show("Saved");
  }, [fetcher.data, shopify]);

  const field = (name: keyof typeof form) => ({
    name,
    value: form[name],
    error: errors?.[name],
    onInput: (event: { currentTarget: { value: string } }) => {
      const { value } = event.currentTarget;
      setForm((current) => ({ ...current, [name]: value }));
    },
  });

  return (
    <s-page heading="Opentrust">
      <s-section heading="Status">
        <s-paragraph>Orders received in the last 30 days: {store.orders_30d}</s-paragraph>
        <s-paragraph>Reviews collected: {store.reviews}</s-paragraph>
      </s-section>

      <s-section heading="Store details shown to customers">
        <s-stack direction="block" gap="base">
          <s-text-field label="Store name" {...field("shown_name")} />
          <s-email-field label="Store email" {...field("shown_email")} />
          <s-text-field label="Store address" details="For example myshop.com" {...field("shown_shop")} />
          <s-number-field
            label="Days to wait before asking for a review"
            details="Counted from the order, from 3 to 90"
            min={3}
            max={90}
            step={1}
            {...field("review_delay_days")}
          />
          <s-button
            variant="primary"
            loading={fetcher.state !== "idle"}
            onClick={() => fetcher.submit(form, { method: "POST" })}
          >
            Save
          </s-button>
        </s-stack>
      </s-section>

      <s-section heading="Show reviews on your store">
        <s-paragraph>
          Add the &quot;Reviews classic&quot; block to your theme. It appears as soon as you receive your first review.
        </s-paragraph>
        <s-button href={editorUrl} target="_top">
          Open theme editor
        </s-button>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
