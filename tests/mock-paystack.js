/* A stand-in for Paystack's payment window (InlineJS v2) used by the browser tests.
   Set window.__PAYSTACK_MODE to "success", "cancel", "decline" or "error" before paying. */
(function () {
  window.PaystackPop = function () { };
  window.PaystackPop.prototype.resumeTransaction = function (code, cb) {
    var ref = code.replace(/^AC_/, ""), mode = window.__PAYSTACK_MODE || "success", DB = window.__MOCKDB;
    window.__paystackOpened = (window.__paystackOpened || 0) + 1;
    setTimeout(function () {
      if (mode === "success") { DB.paystack[ref] = "success"; window.__mockSave(); if (cb.onSuccess) cb.onSuccess({ reference: ref }); }
      else if (mode === "cancel") { if (cb.onCancel) cb.onCancel(); }
      else if (mode === "decline") { DB.paystack[ref] = "failed"; window.__mockSave(); if (cb.onCancel) cb.onCancel(); }
      else if (mode === "error") { if (cb.onError) cb.onError({ message: "The test bank declined the card" }); }
    }, 150);
  };
})();
