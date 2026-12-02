function api(action, params) {
  try {
    let data;
    if (action === 'setupState') data = getSetupState_();
    else if (action === 'testGeminiKey') data = testGeminiKey_(params?.key);
    else if (action === 'previewSetup') data = previewSetup_(params?.form);
    else if (action === 'completeSetup') data = completeSetup_(params?.form, params?.token);
    else return { ok: false, error: 'This action is unavailable.' };
    return { ok: true, data };
  } catch (error) {
    const safe = new Set(['Update the script', 'Open the Expenses menu in the bound Sheet.', 'Open the Sheet as its owner.']);
    return { ok: false, error: error.setupMessage ??
      (safe.has(error.message) ? error.message : 'Could not finish Setup. Check Google permissions and Sheet headers.') };
  }
}
