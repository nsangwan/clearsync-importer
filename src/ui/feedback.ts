export const privacyNotice = "We may keep run inputs and outputs for up to 30 days for accuracy and troubleshooting. We scrub sensitive payment details.";

export function priceFeedback(plan: "clean-pack" | "starter" | "pro" | "business" | "monday") {
  return `
    <div class="price-feedback">
      <button type="button" class="btn" aria-expanded="false" aria-controls="feedback-${plan}">Need a lower price? Tell us what's fair.</button>
      <form id="feedback-${plan}" hidden method="post" action="/api/price-feedback">
        <label>Email<input type="email" name="email" autocomplete="email" maxlength="254" required></label>
        <label>What would you pay / quick note?<input type="text" name="note" maxlength="1000" placeholder="Optional"></label>
        <button class="btn btn-primary" type="submit">Send feedback</button>
        <div role="status"></div>
      </form>
    </div>
    <script>
      (() => {
        const form = document.getElementById("feedback-${plan}");
        const toggle = form.previousElementSibling;
        const send = form.querySelector("button");
        const status = form.querySelector('[role="status"]');
        toggle.onclick = () => {
          form.hidden = !form.hidden;
          toggle.setAttribute("aria-expanded", String(!form.hidden));
          if (!form.hidden) form.elements.email.focus();
        };
        form.onsubmit = async event => {
          event.preventDefault();
          if (send.disabled) return;
          send.disabled = true;
          status.textContent = "Sending…";
          const note = form.elements.note.value.trim();
          const targetPrice = note.match(/^(?:(?:USD|EUR|GBP|CAD|INR)\\s*)?[$€£₹]?\\s*\\d+(?:[.,]\\d+)?/i)?.[0] || "";
          try {
            const response = await fetch(form.action, {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ email: form.elements.email.value, note, targetPrice, plan: "${plan}" })
            });
            const result = await response.json();
            if (response.ok && result.ok) {
              form.reset();
              form.querySelectorAll("label, button").forEach(el => el.hidden = true);
              status.textContent = "Thanks — Nitin will follow up directly.";
              return;
            }
            status.textContent = result.error || "Could not send feedback. Please try again.";
          } catch {
            status.textContent = "Could not send feedback. Please try again.";
          }
          send.disabled = false;
        };
      })();
    </script>`;
}

export const feedbackStyles = `
  .price-feedback { display:grid; justify-items:start; max-width:100%; min-width:0; align-self:flex-start }
  .price-feedback form { margin-top:.75rem; font-size:.875rem; text-align:left }
  .price-feedback label { display:block; margin-bottom:.75rem }
  .price-feedback input { display:block; box-sizing:border-box; width:100%; font-size:1rem; margin-top:.3rem; padding:.55rem; border:1px solid #94a3b8; border-radius:6px }
  .price-feedback [hidden] { display:none }
  .price-feedback [role=status]:not(:empty) { margin-top:.5rem }
`;

export function entryPlans(options?: { showFeedback?: boolean }) {
  const showFeedback = options?.showFeedback ?? true;
  return `<div class="entry-plans">
    <section>
      <h2>One-Time Clean-Pack</h2>
      <p>10,000 rows that never expire. Download the clean CSV, quarantine report and JSON schema. No subscription.</p>
      <a class="btn btn-primary" href="/checkout/clean-pack" target="_blank" rel="noopener noreferrer">Get Clean-Pack · $15 once</a>
      ${showFeedback ? priceFeedback("clean-pack") : ""}
    </section>
    <section>
      <h2>Starter</h2>
      <p>For regular imports. Clean up to 100,000 rows each month with the same three exports.</p>
      <a class="btn" href="/checkout/starter" target="_blank" rel="noopener noreferrer">Start for $19/mo</a>
      ${showFeedback ? priceFeedback("starter") : ""}
    </section>
  </div>`;
}
