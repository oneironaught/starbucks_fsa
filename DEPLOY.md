# Deploying & Sharing Your Free Starbucks Food Safety Audit App

This project is a **100% static Progressive Web App (PWA)** — it needs no backend, no database, and no paid server. You can host and share it completely free.

## Option 1: Netlify Drop (Fastest — ~30 seconds, Free)
1. Go to [https://app.netlify.com/drop](https://app.netlify.com/drop) in any browser.
2. Drag and drop the **`Starbucks`** project folder (`/storage/emulated/10/Documents/Starbucks`) onto the upload area (note: you can exclude `standalone/` and `DEPLOY.md` or upload the whole folder — Netlify serves `index.html` automatically).
3. Netlify immediately gives you a free `https://....netlify.app` URL you can share with any store or partner.
4. On iPhone (Safari -> Share -> **Add to Home Screen**) or Android (Chrome -> Menu -> **Install app**), partners can install it as an offline-capable app.

## Option 2: GitHub Pages (Free Custom Subdomain)
1. Create a free GitHub repository and push the contents of `/storage/emulated/10/Documents/Starbucks`.
2. Go to **Settings -> Pages -> Deploy from a branch** (`main` / root `/`).
3. Your site will be live at `https://<username>.github.io/<repo>/`.

## Option 3: Share Without Hosting (Standalone Single File)
If you want to send the app directly via email, AirDrop, Slack, or Google Drive without hosting a website:
- Share **`standalone/starbucks-food-safety-audit.html`**.
- Anyone can open it directly in Chrome, Safari, Edge, or Firefox on desktop or mobile.
