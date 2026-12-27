# Amazon 4×6 Label Cropper

A 100% client-side web tool for **Amazon India (Easy Ship / Self Ship)** sellers that converts Seller Central shipping label + Tax Invoice PDFs into print-ready **4×6 inch** (`288 × 432 pt`) thermal labels:

- **Removes billing / Tax Invoice pages** automatically (supports both 2-page label + invoice PDFs and combined 1-page PDFs).
- **Extracts SKU, Quantity, and Listing Title** from each order's Tax Invoice and stamps them onto the bottom of the 4×6 label.
- **Highlights multi-quantity orders (`QTY > 1`)** with a bold black badge and summarizes multi-item orders.
- **Preserves crisp vector barcodes** using `pdf-lib` page embedding.
- **Live 4×6 thermal preview & inline editor** to inspect or tweak any SKU, quantity, or title before downloading.
- **Automatic 24/7 PDF storage in the `data` branch:** Includes a Cloudflare Worker ([worker/index.js](worker/index.js)) that stores every uploaded original PDF in the `data` branch of this repository without keeping anything running on your computer.

## Run Locally

```bash
npm install
npm test
npm run serve
```

## Store Uploaded PDFs in the `data` Branch (24/7 Automatic)

Because GitHub Pages serves static browser files and cannot safely hold a GitHub token, [worker/index.js](worker/index.js) runs on Cloudflare Workers (free tier, always-on) and commits each uploaded original PDF into `uploads/YYYY-MM-DD/...` on the `data` branch of `anmolkhurana5205/amazon-label-cropper`.

1. **Create the `data` branch in this repository** (once, from your repo root or on GitHub):
   ```bash
   git push origin main:data
   ```

2. **Create a GitHub Fine-Grained Personal Access Token:**
   - In GitHub **Settings → Developer settings → Personal access tokens → Fine-grained tokens**, create a token scoped to `anmolkhurana5205/amazon-label-cropper`.
   - Under **Repository permissions**, grant **Contents: Read and write**.

3. **Deploy the Cloudflare Worker once (nothing needs to run on your PC afterward):**
   ```bash
   cd worker
   npx wrangler login
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler deploy
   ```
   Copy the deployed `https://amazon-label-cropper-uploader.<your-subdomain>.workers.dev` URL.
   (Settings are in [worker/wrangler.toml](worker/wrangler.toml).)

4. **Set the Worker URL in [src/config.js](src/config.js):**
   ```js
   export const BACKEND_CONFIG = {
     uploadEndpointUrl: 'https://amazon-label-cropper-uploader.your-subdomain.workers.dev',
   };
   ```
   Commit and push to `main` so GitHub Pages updates.

## Publish on GitHub Pages

1. Create an empty repository on GitHub (for example `amazon-label-cropper`) under your account (`anmolkhurana5205`).
2. Push this folder:
   ```bash
   git remote add origin https://github.com/anmolkhurana5205/amazon-label-cropper.git
   git push -u origin main
   ```
3. On GitHub, open **Settings → Pages → Build and deployment**, select **Deploy from a branch**, choose **`main`** and **`/ (root)`**, and click **Save**.
