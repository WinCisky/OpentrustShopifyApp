import { redirect, type LoaderFunctionArgs } from "react-router";

// Shopify opens the app here. Anyone else lands on the public website.
export const loader = ({ request }: LoaderFunctionArgs) => {
  const { searchParams } = new URL(request.url);
  return redirect(searchParams.has("shop") ? `/app?${searchParams}` : "https://opentrust.it");
};
