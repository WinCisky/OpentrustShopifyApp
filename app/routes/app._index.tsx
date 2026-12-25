import { useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { data, useFetcher, useLoaderData, useSearchParams } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getDb } from "../db.server";
import { getReviews, setReviewHidden } from "../models/reviews.server";
import { getStorePage, parseSettings, saveSettings } from "../models/stores.server";
import { authenticate } from "../shopify.server";
import { languageOf, TEXTS } from "../texts";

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
  const { settings, wrong } = parseSettings(form);
  const valid = wrong.length === 0;
  if (valid) await saveSettings(getDb(), shop, settings);
  return { saved: valid, wrong };
}

async function changeReview(shop: string, form: FormData) {
  const hidden = form.get("hidden") === "true";
  const saved = await setReviewHidden(getDb(), shop, String(form.get("review")), hidden).catch((error) => {
    console.error(`[reviews] ${shop}:`, error);
    return false;
  });
  // An error status leaves the page as it is. Without it React Router loads the page again, and fails if the database is down.
  return data({ saved, hidden }, saved ? 200 : 400);
}

/** The same star is in the theme block and on opentrust.it. */
const STAR =
  "M10.9 3.26Q12 0.9 13.1 3.26L14.82 6.94Q15.41 8.21 16.8 8.38L20.83 8.87Q23.41 9.19 21.51 10.97L18.54 13.74Q17.52 14.69 17.78 16.07L18.56 20.06Q19.05 22.61 16.78 21.35L13.22 19.38Q12 18.7 10.78 19.38L7.22 21.35Q4.95 22.61 5.44 20.06L6.22 16.07Q6.48 14.69 5.46 13.74L2.49 10.97Q0.59 9.19 3.17 8.87L7.2 8.38Q8.59 8.21 9.18 6.94Z";

function Stars({ score, label }: { score: number; label: string }) {
  return (
    <span role="img" aria-label={label} style={{ display: "inline-flex" }}>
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
  const [searchParams, setSearchParams] = useSearchParams();
  const language = languageOf(searchParams);
  const t = TEXTS[language];
  const fetcher = useFetcher<typeof changeSettings>();
  const moderation = useFetcher<typeof changeReview>();
  const shopify = useAppBridge();
  const [form, setForm] = useState({
    shown_name: store.shown_name,
    shown_email: store.shown_email,
    shown_shop: store.shown_shop,
    review_delay_days: String(store.review_delay_days),
  });
  const wrong = fetcher.data?.wrong;
  const changing = moderation.formData?.get("review");

  useEffect(() => {
    if (fetcher.data?.saved) shopify.toast.show(t.saved);
  }, [fetcher.data, shopify, t]);
  useEffect(() => {
    if (!moderation.data) return;
    const { saved, hidden } = moderation.data;
    shopify.toast.show(saved ? (hidden ? t.nowHidden : t.nowShown) : t.notChanged, { isError: !saved });
  }, [moderation.data, shopify, t]);

  // Shopify's own parameters stay in the address: the page needs them to load again, and to know the language.
  const goTo = (sort: string, page: number) =>
    setSearchParams((params) => {
      params.set("sort", sort);
      params.set("page", String(page));
      return params;
    });

  const field = (name: keyof typeof form) => ({
    name,
    value: form[name],
    error: wrong?.includes(name) ? t.errors[name] : undefined,
    onInput: (event: { currentTarget: { value: string } }) => {
      const { value } = event.currentTarget;
      setForm((current) => ({ ...current, [name]: value }));
    },
  });

  return (
    <s-page heading="Opentrust">
      <s-section heading={t.status}>
        {reviews.average && (
          <s-paragraph>{t.average(Number(reviews.average).toLocaleString(language, { minimumFractionDigits: 1 }))}</s-paragraph>
        )}
        <s-paragraph>{t.collected(reviews.total, reviews.hidden)}</s-paragraph>
        <s-paragraph>{t.orders(store.orders_30d)}</s-paragraph>
      </s-section>

      <s-section heading={t.reviews}>
        {reviews.total === 0 ? (
          <s-paragraph>{t.none}</s-paragraph>
        ) : (
          <s-stack gap="base">
            <s-paragraph>{t.advice}</s-paragraph>
            {moderation.data?.saved === false && <s-banner tone="critical">{t.notChanged}</s-banner>}
            <s-select
              label={t.sortBy}
              value={reviews.sort}
              onInput={(event: { currentTarget: { value: string } }) => goTo(event.currentTarget.value, 1)}
            >
              {Object.entries(t.sorts).map(([value, label]) => (
                <s-option key={value} value={value}>
                  {label}
                </s-option>
              ))}
            </s-select>
            {reviews.list.map((review) => (
              <s-stack key={review.id} gap="small">
                <s-divider />
                <s-stack direction="inline" gap="small" alignItems="center">
                  <Stars score={review.score} label={t.stars(review.score)} />
                  <s-text color="subdued">{review.date}</s-text>
                  <s-text color="subdued">{review.email ?? t.emailRemoved}</s-text>
                  {review.hidden && <s-badge>{t.hidden}</s-badge>}
                </s-stack>
                {/* Written by strangers: always text, and it may be one endless word. */}
                <s-paragraph>
                  <span style={{ overflowWrap: "anywhere" }}>{review.text}</span>
                </s-paragraph>
                <s-stack direction="inline">
                  {/* React 18 writes false as an attribute, which turns it on: hence undefined. */}
                  <s-button
                    accessibilityLabel={(review.hidden ? t.showLabel : t.hideLabel)(review.score, review.date, review.email ?? t.emailRemoved)}
                    loading={changing === review.id || undefined}
                    disabled={(changing && changing !== review.id) || undefined}
                    onClick={() => moderation.submit({ review: review.id, hidden: String(!review.hidden) }, { method: "POST" })}
                  >
                    {review.hidden ? t.show : t.hide}
                  </s-button>
                </s-stack>
              </s-stack>
            ))}
            {reviews.pages > 1 && (
              <s-stack direction="inline" gap="base" alignItems="center">
                <s-button disabled={reviews.page === 1 || undefined} onClick={() => goTo(reviews.sort, reviews.page - 1)}>
                  {t.previous}
                </s-button>
                <s-text>{t.page(reviews.page, reviews.pages)}</s-text>
                <s-button disabled={reviews.page === reviews.pages || undefined} onClick={() => goTo(reviews.sort, reviews.page + 1)}>
                  {t.next}
                </s-button>
              </s-stack>
            )}
          </s-stack>
        )}
      </s-section>

      <s-section heading={t.details}>
        <s-stack direction="block" gap="base">
          <s-text-field label={t.name} {...field("shown_name")} />
          <s-email-field label={t.email} {...field("shown_email")} />
          <s-text-field label={t.address} details={t.addressHelp} {...field("shown_shop")} />
          <s-number-field
            label={t.days}
            details={t.daysHelp}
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
            {t.save}
          </s-button>
        </s-stack>
      </s-section>

      <s-section heading={t.theme}>
        <s-paragraph>{t.themeHelp}</s-paragraph>
        <s-button href={editorUrl} target="_top">
          {t.openEditor}
        </s-button>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
