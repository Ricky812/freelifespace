"use strict";

const crypto = require("node:crypto");
const { prices } = require("./site.config");

const ORDER_AMOUNTS = Object.fromEntries(prices.map((price) => [
  price.name,
  Object.freeze({ INR: Math.round(price.inr * 100), USD: Math.round(price.usd * 100) })
]));
ORDER_AMOUNTS["15-Minute Demo Call"] = ORDER_AMOUNTS["Demo Call"];
Object.freeze(ORDER_AMOUNTS);

function paymentAmount(packageName, currency) {
  const amount = ORDER_AMOUNTS[packageName] && ORDER_AMOUNTS[packageName][currency];
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw Object.assign(new Error("Choose a valid programme and currency."), { status: 400 });
  }
  return amount;
}

function signaturesMatch(expected, received) {
  if (typeof received !== "string" || !/^[a-f0-9]{64}$/i.test(received)) return false;
  const expectedBuffer = Buffer.from(expected, "hex");
  const receivedBuffer = Buffer.from(received, "hex");
  return expectedBuffer.length === receivedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}

function verifyPaymentSignature(orderId, paymentId, signature, secret) {
  if (!secret || typeof orderId !== "string" || typeof paymentId !== "string") return false;
  const expected = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  return signaturesMatch(expected, signature);
}

function verifyWebhookSignature(rawBody, signature, secret) {
  if (!secret || !Buffer.isBuffer(rawBody)) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return signaturesMatch(expected, signature);
}

function processWebhookEvent(database, eventId, event, onPaid) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const inserted = database.prepare(`
      INSERT OR IGNORE INTO razorpay_webhook_events (event_id, event_type, processed_at)
      VALUES (?, ?, ?)
    `).run(eventId, event.event, new Date().toISOString());
    if (!inserted.changes) {
      database.exec("COMMIT");
      return { duplicate: true };
    }

    let applied = null;
    if (event.event === "payment.captured" || event.event === "order.paid") {
      const payment = event.payload && event.payload.payment && event.payload.payment.entity;
      const order = event.payload && event.payload.order && event.payload.order.entity;
      const orderId = payment && payment.order_id || order && order.id;
      const amount = payment && payment.amount !== undefined
        ? payment.amount
        : order && order.amount_paid !== undefined
          ? order.amount_paid
          : order && order.amount;
      const currency = payment && payment.currency || order && order.currency;
      const paymentId = payment && typeof payment.id === "string" ? payment.id : null;
      const savedOrder = typeof orderId === "string"
        ? database.prepare("SELECT amount, currency, payment_id FROM razorpay_orders WHERE razorpay_order_id = ?").get(orderId)
        : null;

      if (savedOrder && savedOrder.amount === amount && savedOrder.currency === currency &&
          (!paymentId || !savedOrder.payment_id || savedOrder.payment_id === paymentId)) {
        database.prepare(`
          UPDATE razorpay_orders
          SET status = 'paid', payment_id = COALESCE(payment_id, ?), updated_at = ?
          WHERE razorpay_order_id = ? AND (status != 'paid' OR payment_id IS NULL)
        `).run(paymentId, new Date().toISOString(), orderId);
        if (onPaid) onPaid(orderId);
        applied = true;
      } else {
        throw Object.assign(new Error("Razorpay payment event did not match a local order."), { status: 503 });
      }
    }
    database.exec("COMMIT");
    return { received: true, applied };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

async function createRazorpayOrder({ keyId, keySecret, packageName, currency }) {
  const amount = paymentAmount(packageName, currency);
  const receipt = `booking_${crypto.randomUUID().replace(/-/g, "").slice(0, 32)}`;
  const response = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      amount,
      currency,
      receipt,
      notes: { package: packageName }
    }),
    signal: AbortSignal.timeout(15_000)
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw Object.assign(new Error("Razorpay returned an invalid response."), { status: 502 });
  }
  if (!response.ok) {
    throw Object.assign(new Error("Razorpay could not create the payment order."), {
      status: 502,
      upstreamStatus: response.status
    });
  }
  if (typeof result.id !== "string" || !/^order_[A-Za-z0-9]+$/.test(result.id) ||
      result.amount !== amount || result.currency !== currency) {
    throw Object.assign(new Error("Razorpay returned an invalid order."), { status: 502 });
  }
  return { id: result.id, amount, currency };
}

module.exports = {
  createRazorpayOrder,
  paymentAmount,
  processWebhookEvent,
  verifyPaymentSignature,
  verifyWebhookSignature
};
