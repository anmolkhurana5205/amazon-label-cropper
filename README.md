# Amazon 4×6 Label Cropper

A 100% client-side web tool for **Amazon India (Easy Ship / Self Ship)** sellers that converts Seller Central shipping label + Tax Invoice PDFs into print-ready **4×6 inch** (`288 × 432 pt`) thermal labels:

- **Removes billing / Tax Invoice pages** automatically (supports both 2-page label + invoice PDFs and combined 1-page PDFs).
- **Extracts SKU, Quantity, and Listing Title** from each order's Tax Invoice and stamps them onto the bottom of the 4×6 label.
- **Highlights multi-quantity orders (`QTY > 1`)** with a bold black badge and summarizes multi-item orders.
- **Preserves crisp vector barcodes** using `pdf-lib` page embedding.
- **Live 4×6 thermal preview & inline editor** to inspect or tweak any SKU, quantity, or title before downloading.
- **Private & zero-backend:** Runs entirely in your browser and works directly on GitHub Pages with no build step.

## Run Locally

```bash
npm install
npm test
npm run serve
```

## Publish on GitHub Pages

1. Create an empty repository on GitHub (for example `amazon-label-cropper`) under your account (`anmolkhurana5205`).
2. Push this folder:
   ```bash
   git remote add origin https://github.com/anmolkhurana5205/amazon-label-cropper.git
   git push -u origin main
   ```
3. On GitHub, open **Settings → Pages → Build and deployment**, select **Deploy from a branch**, choose **`main`** and **`/ (root)`**, and click **Save**.
