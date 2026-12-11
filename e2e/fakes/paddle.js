// A stand-in for https://cdn.paddle.com/paddle/v2/paddle.js, served by the tests in its place. It implements the
// parts of Paddle.js the app uses (Initialize, PricePreview, Checkout.open) and draws a simple checkout overlay.
// Paying calls the fake Paddle server (through a *.paddle.com URL the tests forward), which creates the
// subscription and sends the app signed webhooks, then the overlay fires `checkout.completed` like Paddle does.
// Tests can change its behaviour before the page loads: window.__fakePaddle = { webhooks: false, webhookDelayMs }.
(function () {
  var options = null;
  var settings = function () {
    return window.__fakePaddle || {};
  };
  function emit(name, data) {
    if (options && typeof options.eventCallback === "function") options.eventCallback({ name: name, data: data || {} });
  }
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") node.textContent = attrs[k];
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) {
      node.appendChild(c);
    });
    return node;
  }

  function open(checkout) {
    var existing = document.getElementById("fake-paddle-checkout");
    if (existing) existing.remove();
    var email = (checkout.customer && checkout.customer.email) || "";
    var card = el("input", { id: "fake-paddle-card", value: "4242 4242 4242 4242", autocomplete: "off" });
    var error = el("p", { role: "alert", style: "color:#b91c1c;min-height:1.2em;margin:0" });
    var pay = el("button", { type: "button", text: "Pay now" });
    var close = el("button", { type: "button", text: "Close checkout", "aria-label": "Close checkout" });
    var dialog = el(
      "div",
      { id: "fake-paddle-checkout", role: "dialog", "aria-modal": "true", "aria-label": "Paddle checkout", style: "position:fixed;inset:0;background:rgba(0,0,0,.5);display:grid;place-items:center;z-index:99999" },
      [
        el("div", { style: "background:#fff;padding:24px;border-radius:12px;display:grid;gap:12px;min-width:300px;font:14px sans-serif" }, [
          el("h2", { text: "Fake Paddle checkout", style: "margin:0;font-size:18px" }),
          el("p", { text: "Paying as " + email, "data-testid": "fake-paddle-email", style: "margin:0" }),
          el("label", { for: "fake-paddle-card", text: "Card number" }),
          card,
          error,
          pay,
          close,
        ]),
      ],
    );
    document.body.appendChild(dialog);
    emit("checkout.loaded", { items: checkout.items });

    close.addEventListener("click", function () {
      dialog.remove();
      emit("checkout.closed", {});
    });
    pay.addEventListener("click", function () {
      pay.disabled = true;
      error.textContent = "";
      var s = settings();
      fetch("https://sandbox-api.paddle.com/__fake/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          card: card.value,
          email: email,
          customData: checkout.customData || null,
          priceId: checkout.items && checkout.items[0] && checkout.items[0].priceId,
          webhooks: s.webhooks !== false,
          webhookDelayMs: s.webhookDelayMs,
        }),
      })
        .then(function (res) {
          return res.json().then(function (body) {
            return { ok: res.ok, body: body };
          });
        })
        .then(function (r) {
          if (!r.ok) {
            error.textContent = r.body.error || "Payment failed";
            pay.disabled = false;
            emit("checkout.payment.failed", {});
            return;
          }
          dialog.remove();
          emit("checkout.completed", { transaction_id: r.body.transaction_id, status: "completed" });
        })
        .catch(function () {
          error.textContent = "Network error";
          pay.disabled = false;
        });
    });
  }

  window.PaddleBillingV1 = {
    Initialized: false,
    Environment: { set: function () {} },
    Initialize: function (opts) {
      options = opts;
      this.Initialized = true;
    },
    Update: function (opts) {
      options = Object.assign({}, options, opts);
    },
    // For tests: fire any Paddle event at the page, e.g. a completed checkout with someone else's transaction.
    __emit: emit,
    PricePreview: function () {
      return Promise.resolve({ data: { details: { lineItems: [{ formattedTotals: { total: "€39.00" } }] } } });
    },
    Checkout: {
      open: open,
      close: function () {
        var d = document.getElementById("fake-paddle-checkout");
        if (d) d.remove();
      },
    },
  };
})();
