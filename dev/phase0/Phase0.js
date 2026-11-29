function phase0Check(bankId) {
  const banks = [
    { id: 'mandiri', sender: 'noreply.livin@bankmandiri.co.id' },
    { id: 'jenius', sender: 'jenius_noreply@smbci.com' },
  ].filter(({ id }) => bankId == null || id === bankId).map(phase0CheckBank_);
  if (!banks.length) return { ok: false, error: 'Unknown bank.' };

  const gmail = banks.every((bank) => bank.fetched > 0 && bank.withText > 0 && !bank.decodeErrors && !bank.error);
  const authentication = banks.every((bank) => bank.dkimPass + bank.dmarcPass > 0);
  const gemini = phase0CheckGemini_();
  return { ok: gmail && authentication && gemini.ok, gmail, authentication, banks, gemini };
}

function phase0CheckBank_({ id, sender }) {
  const result = { bank: id, listed: 0, fetched: 0, withText: 0, decodeErrors: 0, dkimPass: 0, dmarcPass: 0 };
  const domain = sender.split('@')[1];
  try {
    const { messages = [] } = Gmail.Users.Messages.list('me', {
      q: `from:${sender} newer_than:90d`,
      maxResults: 5,
    });
    result.listed = messages.length;
    for (const { id: messageId } of messages) {
      const { payload } = Gmail.Users.Messages.get('me', messageId, { format: 'full' });
      result.fetched++;
      try {
        result.withText += Number(phase0HasText_(payload));
      } catch (_) {
        result.decodeErrors++;
      }
      const { dkim, dmarc } = phase0Authentication_(payload?.headers ?? [], domain);
      result.dkimPass += Number(dkim);
      result.dmarcPass += Number(dmarc);
    }
  } catch (_) {
    result.error = 'Gmail search or fetch failed.';
  }
  return result;
}

function phase0HasText_(part) {
  if (!part) return false;
  const data = part.body?.data;
  if (/^text\/(plain|html)$/i.test(part.mimeType) && data) {
    return Utilities.newBlob(phase0BodyBytes_(data)).getDataAsString().length > 0;
  }
  return (part.parts ?? []).some(phase0HasText_);
}

function phase0BodyBytes_(data) {
  // The Apps Script Advanced Gmail service can supply decoded bytes directly.
  if (Array.isArray(data)) return data;
  const encoded = data.replace(/\s/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const padded = encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=');
  return Utilities.base64DecodeWebSafe(padded);
}

function phase0Authentication_(headers, domain) {
  const result = { dkim: false, dmarc: false };
  const header = headers.find(({ name, value }) =>
    name.toLowerCase() === 'authentication-results' && /^\s*mx\.google\.com\s*;/i.test(value));
  for (const entry of header?.value.toLowerCase().split(';').slice(1) ?? []) {
    if (/^\s*dkim=pass(?=\s|$)/.test(entry)) {
      const signingDomain = entry.match(/\sheader\.d=([\w.-]+)/)?.[1];
      const identityDomain = entry.match(/\sheader\.i=[^\s@]*@([\w.-]+)/)?.[1];
      result.dkim = result.dkim || (signingDomain ?? identityDomain) === domain;
    }
    if (/^\s*dmarc=pass(?=\s|$)/.test(entry)) {
      result.dmarc = result.dmarc || entry.match(/\sheader\.from=([\w.-]+)/)?.[1] === domain;
    }
  }
  return result;
}

function phase0CheckGemini_() {
  try {
    const key = PropertiesService.getUserProperties().getProperty('GEMINI_API_KEY')?.trim();
    if (!key) return { ok: false, error: 'Gemini key is missing from User Properties.' };

    const response = UrlFetchApp.fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',
      {
        method: 'post',
        contentType: 'application/json',
        headers: { 'x-goog-api-key': key },
        muteHttpExceptions: true,
        followRedirects: false,
        payload: JSON.stringify({
          contents: [{ parts: [{ text: 'Return an object with status set to ready.' }] }],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: { status: { type: 'STRING', enum: ['ready'] } },
              required: ['status'],
            },
          },
        }),
      },
    );
    const status = response.getResponseCode();
    if (status !== 200) return { ok: false, error: `Gemini returned HTTP ${status}.` };
    const parts = JSON.parse(response.getContentText()).candidates?.[0]?.content?.parts ?? [];
    const output = JSON.parse(parts.filter((part) => !part.thought).map((part) => part.text).join(''));
    if (output?.status !== 'ready' || Object.keys(output).length !== 1) {
      return { ok: false, error: 'Gemini output failed schema validation.' };
    }
    return { ok: true };
  } catch (_) {
    return { ok: false, error: 'Gemini request or JSON decoding failed.' };
  }
}

function phase0AddDevMenu_() {
  SpreadsheetApp.getUi().createMenu('DEV checks')
    .addItem('Set Gemini key', 'phase0SaveGeminiKey').addToUi();
}

function phase0SaveGeminiKey() {
  const ui = SpreadsheetApp.getUi();
  const result = ui.prompt('Phase 0 Gemini key', 'Enter the API key from Google AI Studio.', ui.ButtonSet.OK_CANCEL);
  if (result.getSelectedButton() === ui.Button.OK && result.getResponseText().trim()) {
    PropertiesService.getUserProperties().setProperty('GEMINI_API_KEY', result.getResponseText().trim());
  }
}

function doGet() {
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('Expenses DEV check')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}
