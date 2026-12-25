import { useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { data, useFetcher, useLoaderData, useSearchParams } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getDb } from "../db.server";
import { getReviews, type ReviewSort, setReviewHidden } from "../models/reviews.server";
import { getStorePage, parseSettings, saveSettings } from "../models/stores.server";
import { authenticate } from "../shopify.server";

const SORTS: Record<ReviewSort, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  highest: "Highest score",
  lowest: "Lowest score",
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const store = await getStorePage(getDb(), session.shop);
  const reviews = await getReviews(getDb(), session.shop, new URL(request.url).searchParams);
  const block = `${process.env.SHOPIFY_API_KEY}/classic`;
  return {
    store,
    reviews,
    editorUrl: `https://${session.shop}/admin/themes/current/editor?template=index&addAppBlockId=${block}&target=newAppsSection`,
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  // The store always comes from Shopify's signed token, never from the form.
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  return form.has("review") ? changeReview(session.shop, form) : changeSettings(session.shop, form);
};

async function changeSettings(shop: string, form: FormData) {
  const { settings, errors, valid } = parseSettings(form);
  if (valid) await saveSettings(getDb(), shop, settings);
  return { saved: valid, errors };
}

async function changeReview(shop: string, form: FormData) {
  const hidden = form.get("hidden") === "true";
  const saved = await setReviewHidden(getDb(), shop, String(form.get("review")), hidden).catch((error) => {
    console.error(`[reviews] ${shop}:`, error);
    return false;
  });
  const done = hidden ? "Review hidden" : "Review shown";
  // An error status leaves the page as it is. Without it React Router loads the page again, and fails if the database is down.
  return data({ saved, message: saved ? done : "The review was not changed. Try again, or reload the page." }, saved ? 200 : 400);
}

/** The same star is in the theme block and on opentrust.it. */
const STAR =
  "M10.9 3.26Q12 0.9 13.1 3.26L14.82 6.94Q15.41 8.21 16.8 8.38L20.83 8.87Q23.41 9.19 21.51 10.97L18.54 13.74Q17.52 14.69 17.78 16.07L18.56 20.06Q19.05 22.61 16.78 21.35L13.22 19.38Q12 18.7 10.78 19.38L7.22 21.35Q4.95 22.61 5.44 20.06L6.22 16.07Q6.48 14.69 5.46 13.74L2.49 10.97Q0.59 9.19 3.17 8.87L7.2 8.38Q8.59 8.21 9.18 6.94Z";

function Stars({ score }: { score: number }) {
  return (
    <span role="img" aria-label={`${score} out of 5 stars`} style={{ display: "inline-flex" }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <svg key={n} viewBox="0 0 24 24" width="16" height="16" fill="currentColor" opacity={n <= score ? 1 : 0.25} aria-hidden="true">
          <path d={STAR} />
        </svg>
      ))}
    </span>
  );
}

export default function Home() {
  const { store, reviews, editorUrl } = useLoaderData<typeof loader>();
  const [, setSearchParams] = useSearchParams();
  const fetcher = useFetcher<typeof changeSettings>();
  const moderation = useFetcher<typeof changeReview>();
  const shopify = useAppBridge();
  const [form, setForm] = useState({
    shown_name: store.shown_name,
    shown_email: store.shown_email,
    shown_shop: store.shown_shop,
    review_delay_days: String(store.review_delay_days),
  });
  const errors = fetcher.data?.errors;
  const changing = moderation.formData?.get("review");

  useEffect(() => {
    if (fetcher.data?.saved) shopify.toast.show("Saved");
  }, [fetcher.data, shopify]);
  useEffect(() => {
    if (moderation.data) shopify.toast.show(moderation.data.message, { isError: !moderation.data.saved });
  }, [moderation.data, shopify]);

  // Shopify's own parameters stay in the address: the page needs them to load again.
  const goTo = (sort: string, page: number) =>
    setSearchParams((params) => {
      params.set("sort", sort);
      params.set("page", String(page));
      return params;
    });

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
        {reviews.average && <s-paragraph>Average score: {reviews.average} out of 5, hidden reviews included</s-paragraph>}
        <s-paragraph>
          Reviews collected: {reviews.total}
          {reviews.hidden > 0 && `, ${reviews.hidden} hidden`}
        </s-paragraph>
        <s-paragraph>Orders received in the last 30 days: {store.orders_30d}</s-paragraph>
      </s-section>

      <s-section heading="Reviews">
        {reviews.total === 0 ? (
          <s-paragraph>No reviews yet. They will appear here as soon as customers write them.</s-paragraph>
        ) : (
          <s-stack gap="base">
            <s-paragraph>
              Hide a review for offensive language or advertising, not for a negative opinion. A hidden review disappears
              from your store and from opentrust.it.
            </s-paragraph>
            {moderation.data?.saved === false && <s-banner tone="critical">{moderation.data.message}</s-banner>}
            <s-select
              label="Sort by"
              value={reviews.sort}
              onInput={(event: { currentTarget: { value: string } }) => goTo(event.currentTarget.value, 1)}
            >
              {Object.entries(SORTS).map(([value, label]) => (
                <s-option key={value} value={value}>
                  {label}
                </s-option>
              ))}
            </s-select>
            {reviews.list.map((review) => (
              <s-stack key={review.id} gap="small">
                <s-divider />
                <s-stack direction="inline" gap="small" alignItems="center">
                  <Stars score={review.score} />
                  <s-text color="subdued">{review.date}</s-text>
                  <s-text color="subdued">{review.email}</s-text>
                  {review.hidden && <s-badge>Hidden</s-badge>}
                </s-stack>
                {/* Written by strangers: always text, and it may be one endless word. */}
                <s-paragraph>
                  <span style={{ overflowWrap: "anywhere" }}>{review.text}</span>
                </s-paragraph>
                <s-stack direction="inline">
                  {/* React 18 writes false as an attribute, which turns it on: hence undefined. */}
                  <s-button
                    accessibilityLabel={`${review.hidden ? "Show" : "Hide"} the ${review.score}-star review of ${review.date} by ${review.email}`}
                    loading={changing === review.id || undefined}
                    disabled={(changing && changing !== review.id) || undefined}
                    onClick={() => moderation.submit({ review: review.id, hidden: String(!review.hidden) }, { method: "POST" })}
                  >
                    {review.hidden ? "Show" : "Hide"}
                  </s-button>
                </s-stack>
              </s-stack>
            ))}
            {reviews.pages > 1 && (
              <s-stack direction="inline" gap="base" alignItems="center">
                <s-button disabled={reviews.page === 1 || undefined} onClick={() => goTo(reviews.sort, reviews.page - 1)}>
                  Previous
                </s-button>
                <s-text>
                  Page {reviews.page} of {reviews.pages}
                </s-text>
                <s-button disabled={reviews.page === reviews.pages || undefined} onClick={() => goTo(reviews.sort, reviews.page + 1)}>
                  Next
                </s-button>
              </s-stack>
            )}
          </s-stack>
        )}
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
            loading={fetcher.state !== "idle" || undefined}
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
