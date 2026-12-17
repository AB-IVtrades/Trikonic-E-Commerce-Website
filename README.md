# Trikonic Imports storefront

A small static storefront, ready to push to a Git repository and deploy on Vercel. No build step or package installation is needed.

## Preview locally

Open `index.html` in a browser, or run a local static server from this folder (for example `python3 -m http.server 8000`) and visit `http://localhost:8000`.

## Customer accounts, saved carts, and order history

The storefront uses the Supabase project **Trikonic E-Commerce Website**. `config.js` contains its project URL and public publishable key; a publishable key is meant for browser code. Never put a Supabase secret or service-role key in this repository.

The `public.orders` and `public.site_settings` tables are defined in `supabase/schema.sql` and are installed in the connected Supabase project. To set them up in another project, run that SQL in **Supabase → SQL Editor**. Row Level Security lets authenticated customers insert orders and read only orders linked to their own account. Customers cannot update order status or read another customer's data. The site settings table exposes only the storefront maintenance flag; its update policy is restricted to the admin email configured in `config.js` (`nkab200321@gmail.com`). Update that email in both `config.js` and the policy in `supabase/schema.sql`/the matching migration if the admin account changes.

In **Supabase → Authentication → URL Configuration**, use `https://trikonicimports.com` as the Site URL and allow the live site and local preview:

- `https://trikonicimports.com`
- `https://trikonic-e-commerce-website.vercel.app`
- `http://localhost:8000` for local preview

Email confirmation is expected for new accounts. The branded confirmation page is `confirm.html`. The matching email HTML is in `email-templates/confirm-signup.html`. To send those account emails through Resend:

1. In Resend, add and verify a sending domain you control. Add the DNS records Resend provides, and use one of its verified addresses as the sender (for example, `accounts@trikonicimports.com`, if that address/domain is verified).
2. Create a Resend API key in the Resend dashboard. Keep it private; do not put it in this repository, `config.js`, or a customer-facing Vercel environment variable.
3. In **Supabase → Authentication → Emails → SMTP Settings**, enable custom SMTP and enter: Host `smtp.resend.com`, Port `465`, Username `resend`, Password your Resend API key, Sender email the verified address, and Sender name `Trikonic Imports`. Save the settings. Supabase documents Resend as a supported SMTP provider; Resend's SMTP password is an API key.
4. Go to **Supabase → Authentication → Email Templates → Confirm signup**, set the subject to `Confirm your Trikonic Imports account`, and paste the HTML from `email-templates/confirm-signup.html`. Its button opens the branded page on the Site URL domain, where the one-time token is verified and the customer is signed into their account.
5. Sign up with an email address you can check and confirm that the email arrives and the link returns to the site.

The confirmation page and logo are already branded in the website code. Until custom SMTP is enabled, Supabase's built-in sender is for limited testing and may not send to arbitrary customer addresses. Never share your Resend API key in chat or commit it to GitHub.

The bag is saved in the browser's local storage, so it survives closing and reopening the site on that same browser/device. Checkout prompts new visitors to create an account first (existing customers can switch to sign in); an authenticated account is required to submit an order request. New requests are stored in Supabase for the customer's order history and also sent to the existing Google Sheet for the team.

## Store maintenance mode

Sign in to the site using the admin account (`nkab200321@gmail.com`) and open **My account**. The account panel has a **Storefront control** button to turn maintenance mode on or off. Shoppers see a temporary maintenance page while the catalog and ordering controls are unavailable; the signed-in admin can still access the store and the control. Supabase RLS checks the authenticated email claim when accepting a change, so changing browser code or signing in as an ordinary customer cannot enable or disable the setting. The single boolean is readable by the storefront so it can display the right page. Maintenance follows this saved manual setting at all hours. Turning maintenance on starts a shared five-minute warning and countdown. Shoppers can check out until the countdown ends. Turn maintenance off to cancel the warning or reopen the storefront.

## Manage products in the admin dashboard

1. Open **Admin dashboard → Products** and complete authenticator verification.
2. Select **Add product**. Enter a unique SKU, a product name, and a category. Choose **Pre-order**, **In stock**, or **Out of stock**. Stock quantity is optional for in-stock listings.
3. Add a main photo. Use an HTTPS image URL or a deployed website path such as `images/raffia-tote.webp`. Put extra photos on separate lines. Use `Black | images/black-bag.webp` to link an image to a colour, or use the exact product type if there are no colours. Enter specifications as one `Name: value` pair per line.
4. Under **Pricing**, type the price you want the customer to pay for the item and choose **GHS** or **USD**. Enter shipping separately and choose its currency. A blank fee adds no shipping charge. Shipping is charged for each unit purchased. The dashboard shows what one unit costs the customer in GHS.
5. For different option prices, first add the available colours, sizes or types, separated by commas. Then enter one price per line in **Variant prices**, using the product's selling currency. Examples are `Black | M: 25` for a colour and size, `Deluxe: 30` for a type, and `14 inches | 4 x 4: 45` for a hair length and closure. Unpriced options use the regular selling price. Open **Preview variant totals** to see the converted prices and shipping.
6. To run a sale, enter a sale price below the regular selling price and check **Enable flash sale**. For a priced variant, the sale applies only if it is cheaper than that variant's regular price. **Estimated buying cost** is optional and private. The profit preview subtracts it from the selected base selling price before shipping or fees.
7. Choose **Save & publish** to list the product or **Save as draft** to finish later. Find any product by name or SKU, then choose **Edit** to update it. Choose **Save & hide** to remove a published item from the shop while keeping its record.

Open **Pricing settings** in Products to update the shared GHS-per-USD rate. At GH₵12.40 per USD, a USD 20 item costs GH₵248, and GH₵30 shipping brings one unit to GH₵278. New catalog prices apply to future checkouts. Existing orders keep their stored prices.

Supabase is the live catalog after the cutover. The spreadsheet is a reference copy for earlier work and private business records. The migration preserved the 206 published SKUs, product details, photos, variants, original USD selling prices and shipping inputs. To verify the cutover, compare the published database projection with the previous public catalog before enabling the database source, then recheck the public endpoint. The private source flag allows the operator to restore the previous feed if a cutover fails.

## Send order requests to Google Sheets

Customers must sign in or create and confirm an account before checkout. Orders are saved to Supabase and `Trikonic Orders` in Google Sheets. The customer is then sent to Paystack hosted checkout to pay by supported card or mobile money. The payment receipt and tracking number are emailed only after the signed Paystack webhook is verified; SMS is optional and requires Hubtel credentials. The downloadable PDF before payment is an order summary, not proof of payment. Shipping fees entered in **Website Catalog** are included in shop and product-option prices. The cart and checkout separate the item subtotal and shipping in GHS. Shipping is charged for each unit purchased. When setting a separate rate, adjust the regular, variant and sale prices as applicable to avoid counting the same shipping fee twice.

To connect the order form and product catalog to the existing Sheet:

1. In the Trikonic spreadsheet choose **Extensions → Apps Script**.
2. Replace the editor contents with `google-apps-script.gs` from this project and save. It reads the `Website Catalog` tab and writes new orders to `Trikonic Orders`.
3. In the function picker, choose `setupTrikonicOrdersSheet` and click **Run** once. Approve the Apps Script authorization prompt. This immediately adds separate `Order Date` and `Order Time` columns, preserves the existing order columns, and fills times for existing rows from their timestamp. New orders also get the date and time automatically.
4. In Apps Script choose **Deploy → Manage deployments**, edit the Web App deployment, select **New version**, and deploy. Keep **Execute as** set to your account and **Who has access** set to **Anyone**. The Web App URL should remain the same, so `config.js` does not need a change.
5. Refresh the website. Submit one clearly marked test order and check `Trikonic Orders` and **My account → Order history**; remove any test records afterwards.

The Web App must accept requests from website visitors, so its URL is public. Keep only order fields in this spreadsheet, restrict spreadsheet access to your team, and redeploy the Apps Script deployment after changing its code. Google Apps Script redirects its response, so the browser cannot verify the Sheet write; check the Sheet when you first set this up.

### Update order status from the Sheet

The customer’s **My account → Order history** shows a private tracking timeline. Change the `Status` cell in column J of `Trikonic Orders`; the dropdown offers `Order Received`, `Payment Made`, `Order Placed`, `Order Shipped`, `Order Arrived in Ghana`, `Order Arrived at Warehouse`, `Order Ready for Collection`, `Order Delivered`, and `Order Cancelled`. An installable Apps Script edit trigger sends only that order number and status to the Supabase `order-status-sync` function. Supabase records each change, and the customer can open the order card and refresh to see the latest status. The function validates a shared secret and updates by order number; order reads remain protected by the customer ownership policies.

One-time secure setup:

1. In a terminal, run `openssl rand -hex 32` to make a private shared token. Keep it out of chat and source control.
2. In **Supabase → Edge Functions → Secrets**, add `ORDER_STATUS_SYNC_TOKEN` with that value. The `order-status-sync` Edge Function is deployed. Its endpoint is `https://wxhdfrnjoohiktqujbik.supabase.co/functions/v1/order-status-sync`.
3. In the spreadsheet, open **Extensions → Apps Script → Project Settings → Script properties** and add `TRIKONIC_STATUS_SYNC_TOKEN` with the exact same value.
4. Replace the Apps Script editor contents with `google-apps-script.gs` and save. Run `authorizeTrikonicStatusSync` once manually and approve Google's external request permission. This grants the scope that an edit trigger cannot prompt for itself.
5. Run `setupTrikonicOrdersSheet` and `setupOrderStatusSync` once each. The first function refreshes the Status dropdown; the second installs the edit trigger.
6. Choose **Deploy → Manage deployments**, edit the existing Web App, choose **New version**, and deploy. The existing Web App URL stays the same.
7. Change a test order’s status in column J and confirm the cell note says it synced. Open that customer’s account, click **Refresh**, and expand the order to view its tracking timeline. Avoid using a real customer order for the test.

Keep the shared token only in the Supabase function secret and Apps Script project properties. If it is exposed, replace it in both places. A sheet status edit is the staff control; customers can only read their own order and status history.

### Customer order cancellation

Customers can cancel an order from its expanded card in **My account → Order history** while its status is `Order Received`, `Payment Made`, or `Order Placed`. The cancellation endpoint verifies the signed-in user owns that order, then rechecks the spreadsheet status under a script lock before setting it to `Order Cancelled`. The sheet's existing edit trigger syncs the status and tracking event back to Supabase. Once the status reaches `Order Shipped` or later, the customer cancellation button is hidden and the endpoint rejects cancellation even if called directly.

The `customer-cancel-order` Edge Function requires a signed-in Supabase JWT and uses the existing `ORDER_STATUS_SYNC_TOKEN` secret to authenticate its request to Apps Script. The same value must remain in Apps Script project properties as `TRIKONIC_STATUS_SYNC_TOKEN`. After updating `google-apps-script.gs`, save it and redeploy the Web App as a **New version**. The existing `TRikonicOrderEndpoint` in `config.js` is passed to the function; it is a public Apps Script URL, while the shared token remains server-side.

## Deploy on Vercel

1. Create the Git repository when you are ready and put these project files at its root.
2. Import that repository in Vercel. This is a static site, so no framework, build command, or output directory is needed; Vercel can deploy the root as-is.
3. After deployment, add your domain in the Vercel project’s **Settings → Domains**. At your domain registrar, use the DNS records Vercel shows for that domain.

## Before launch

- Replace example catalog items and stock photos with your actual products and images.
- Set a real contact email in `app.js` (the email fallback) and `index.html` (the newsletter link and footer if desired).
- Add clear delivery, returns, and privacy information for your business.
- Verify Paystack payment using test mode before enabling live keys. The server checks the transaction amount, currency, reference, and verified status before setting an order to `Payment Made`.
- Keep Paystack and Resend API keys in Supabase Edge Function secrets only. Never add them to `config.js`, the website, GitHub, or chat.

### Paystack online payments and tracking notices

The checkout uses Paystack's hosted checkout. Orders remain unpaid until the webhook signature and Paystack's server-side transaction verification both succeed. The backend checks the paid amount and currency against the saved order. After confirmation it updates the Supabase order status, advances the Google Sheet status from `Order Received` to `Payment Made`, and emails the customer their order/tracking number. Customers can retry a pending payment from **My account → Order history**.

Set these values in **Supabase → Edge Functions → Secrets** (do not paste secrets into chat or source files):

- `PAYSTACK_SECRET_KEY`: start with the Paystack **test secret key**. Switch to the live secret key only after a successful test and business verification.
- `PAYSTACK_WEBHOOK_SECRET`: the webhook signing secret (`whsec_...`) generated in Paystack **Developers → API configuration** for the same environment. The handler also accepts Paystack's legacy signature while the dashboard still sends it.
- `RESEND_API_KEY`: the Resend API key for order emails.
- `TRIKONIC_FROM_EMAIL`: a sender on the verified domain, for example `Trikonic Imports <orders@trikonicimports.com>`.
- `ORDER_STATUS_SYNC_TOKEN`: the same private token as Apps Script property `TRIKONIC_STATUS_SYNC_TOKEN`.
- `APPS_SCRIPT_ORDER_ENDPOINT`: the Apps Script Web App URL already in `config.js`.

In Paystack **Developers → API configuration** (test mode), generate a webhook signing secret and add it as `PAYSTACK_WEBHOOK_SECRET` in Supabase. Set the webhook URL to `https://wxhdfrnjoohiktqujbik.supabase.co/functions/v1/paystack-webhook` in the test environment's webhook settings. Keep the webhook and both Paystack secrets in test mode during testing. The webhook does not use a browser return page as proof of payment.

Before testing, replace the Apps Script editor contents with this repository's `google-apps-script.gs`, save, and deploy it as a **new Web App version**. Keep the same `TRIKONIC_STATUS_SYNC_TOKEN` script property and make sure `APPS_SCRIPT_ORDER_ENDPOINT` points at that deployment. Payment confirmations will retry the webhook until the Sheet status update and email notification both succeed.

For optional SMS order-number notices, set up a Hubtel SMS account and approved sender ID, then add `HUBTEL_SMS_CLIENT_ID`, `HUBTEL_SMS_CLIENT_SECRET`, and `HUBTEL_SMS_SENDER_ID` as Supabase Edge Function secrets. A valid Ghana mobile number must be entered in the order contact field. Without these Hubtel secrets, email notifications still work.

Before taking real payments, complete Paystack business activation and test card/mobile-money flows, failed payments, retries, and spreadsheet status updates. The total charged is the item subtotal plus each item’s shipping fee multiplied by its quantity.
