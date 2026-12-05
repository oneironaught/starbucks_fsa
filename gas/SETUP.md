# Enabling Silent Background PDF Emailing for Store #82732

Your app already generates a real binary `.pdf` file in-browser and supports automatic PDF download + phone Share/Mail handoff to `us1699727@starbucks.com` out of the box.

To make Store `#82732` submissions send the PDF **silently in the background** with zero Mail app popup (100% free via Google Apps Script):

1. Open [script.google.com](https://script.google.com) and click **New project**.
2. Delete any starter code and paste the contents of `gas/Code.gs`.
3. Click **Deploy → New deployment**.
4. Click the gear icon next to **Select type** and choose **Web app**.
   - **Execute as**: `Me`
   - **Who has access**: `Anyone`
5. Click **Deploy**, authorize Gmail/Mail sending when prompted, and copy the **Web app URL** (`https://script.google.com/macros/s/.../exec`).
6. Either:
   - Tap the **Store 82732 Auto-Email** badge inside the app to paste the URL (or share it in chat so it can be embedded into `js/app.js` for all store partners automatically).
