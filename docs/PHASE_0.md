# Phase 0 DEV checks

## 1. Connect the private DEV project

1. In the Google account that receives the bank alerts, create a private Sheet named **Expenses — DEV**. Open **Extensions → Apps Script**, then copy the Script ID from **Project Settings**.
2. Create a standard project in [Google Cloud Console](https://console.cloud.google.com/). Record the **Project ID** and the numeric **Project number**. Enable the [Apps Script API](https://console.cloud.google.com/apis/library/script.googleapis.com) and [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) in that project. [Google Cloud projects for Apps Script](https://developers.google.com/apps-script/guides/cloud-platform-projects)
3. In **Google Auth Platform**, configure the audience as **External** and leave the app in **Testing**. Add your own Google account as a test user. Under **Clients**, create a **Desktop app** OAuth client and save its downloaded JSON as `~/.config/expense-dev/client_secret.json`. [clasp OAuth setup](https://github.com/google/clasp/blob/clasp-v3.4.1/docs/run.md)
4. In Apps Script, open **Project Settings → Google Cloud Platform project → Change project** and enter the numeric Project number. Turn on the Apps Script API in [Apps Script user settings](https://script.google.com/home/usersettings).
5. From the repository root, run `node dev/phase0/build.mjs`. Create `.build-dev/.clasp.json` locally with the Script ID and the Cloud **Project ID**. Use the string Project ID here.

   ```json
   {
     "scriptId": "YOUR_APPS_SCRIPT_ID",
     "projectId": "YOUR_CLOUD_PROJECT_ID"
   }
   ```

6. Log in from the build directory and approve access in the browser. This uses the pinned clasp version through npx.

   ```sh
   cd .build-dev
   npx --yes --package=@google/clasp@3.4.1 -- clasp login --user dev --use-project-scopes --include-clasp-scopes --creds "$HOME/.config/expense-dev/client_secret.json"
   ```

Keep `.clasp.json`, the downloaded OAuth client JSON, and clasp credentials local.

## 2. Push, authorize, and run the checks

After logging in, tell Codex the local config and login are ready. The first push uses these commands from `.build-dev`. The status should list `appsscript.json`, `Phase0.js`, `Index.html`, `Strings.html` and `Styles.html` as tracked. Confirm the manifest replacement only for the new private DEV project.

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user dev show-file-status
npx --yes --package=@google/clasp@3.4.1 -- clasp --user dev push
```

Then, as the owner:

1. Refresh the Apps Script editor. Choose **Deploy → New deployment → API Executable**. Set access to **Only myself** and deploy. The private executable and the clasp OAuth client use the same standard Cloud project. [Execute Apps Script from the API](https://developers.google.com/apps-script/api/how-tos/execute)
2. In the editor, choose `phase0Check` and click **Run** to approve the Google permission prompt if it appears.
3. Create a Gemini API key in [Google AI Studio](https://aistudio.google.com/apikey). Reload the DEV Sheet, choose **DEV checks → Set Gemini key**, and enter the key there. The menu stores it in the owner's User Properties.
4. Make sure the DEV account has a recent Mandiri alert. From `.build-dev`, run the Mandiri and Gemini checks:

   ```sh
   npx --yes --package=@google/clasp@3.4.1 -- clasp --user dev run phase0Check --params '["mandiri"]'
   ```

The report should return `ok: true`. For each bank it shows counts for messages listed, messages fetched, messages with decoded text, and domain-matching DKIM and DMARC passes. It checks up to five messages per bank from the last 90 days. You can also open a real alert for each bank in Gmail, select **More → Show original**, and confirm that the expected bank domain has a DKIM or DMARC pass. Share only pass/fail or the counts in the report. The Gemini check sends a fixed synthetic prompt and validates the resulting JSON.

To verify Jenius mail in the DEV Gmail account, run its live check from the same directory:

```sh
npx --yes --package=@google/clasp@3.4.1 -- clasp --user dev run phase0Check --params '["jenius"]'
```

## 3. Check the web app on both phones

Create a second deployment with **Deploy → New deployment → Web app**. Select **Execute as me** and **Who has access → Only myself**. Use the deployed `/exec` URL on iOS Safari and Android Chrome. [Apps Script web app settings](https://developers.google.com/apps-script/manifest/web-app-api-executable#webapp)

| Check | What to report for each phone |
| --- | --- |
| Viewport and Google banner | Report the viewport shown in portrait, whether the banner appears, and whether it covers the button or requires sideways scrolling. |
| Ionic and Ionicons | Confirm the page shows **Components loaded**, the button is styled, and the save icon is visible. |
| Local storage | Tap **Save test value**. Reload and confirm the displayed value is still there. |
| Home-screen bookmark | Add the page to the home screen and confirm the bookmark opens the deployment. |
| Two signed-in accounts | Open the deployment with two Google accounts signed in and report what happens. If it fails, confirm that it opens in a browser profile or private window signed in only as the owner. |

## Validation status

| Check | Result |
| --- | --- |
| Mandiri Gmail and authentication | Passed. Five fetched messages had decoded text and passed both DKIM and DMARC. |
| Jenius Gmail and authentication | Passed. Two fetched messages had decoded text and passed both DKIM and DMARC. |
| Gemini | Passed. The live response matched the JSON schema. |
| Desktop Chrome | The deployed page rendered in dark mode, and Ionic and Ionicons loaded. |
| iOS Safari | The deployed page fit a 393 × 694 viewport without sideways scrolling. Ionic and Ionicons loaded, and no Google banner covered the page in the screenshot. The saved value survived refresh and reopening a closed Safari tab. The deployment opened while two Google accounts were signed in. |
| iOS home-screen bookmark | The bookmark reopened the deployment with the saved value reset. When the dashboard opens with an empty cache, it loads its data from the Sheet through `bootstrap`. |
| Samsung Internet on Android | Ionic and Ionicons loaded in dark mode at 360 px wide. The Google banner reduced the viewport from 736 px to 651 px high and left the save button visible. The owner confirmed that the saved value survived reload. |
| Android Chrome | Chrome-specific behavior, the home-screen bookmark, and access with two signed-in Google accounts can be checked on Android as follow-ups. |

The Android check can run alongside Phase 1.
