(() => {
  globalThis.lmsBindAnswerImport = function (button, container, sendBg, onImported) {
    const style = document.createElement("style");
    style.textContent = `
      .lms-answer-dialog { box-sizing: border-box; width: min(340px, calc(100% - 24px));
        padding: 18px; border: 1px solid #334155; border-radius: 12px; background: #131c2e;
        color: #f1f5f9; color-scheme: dark; font: 13px/1.45 system-ui, sans-serif; }
      .lms-answer-dialog:modal { overscroll-behavior: contain; }
      .lms-answer-dialog::backdrop { background: #020617a6; overflow: hidden; overscroll-behavior: contain; }
      .lms-answer-dialog h1 { margin: 0 0 6px; font-size: 17px; color: inherit; }
      .lms-answer-dialog p { margin: 0 0 14px; color: #b5c1d1; }
      .lms-answer-dialog label { display: block; margin-bottom: 6px; }
      .lms-answer-dialog input { width: 100%; color: inherit; font: inherit; }
      .lms-answer-dialog output { display: block; color: #fca5a5; margin-top: 8px; }
      .lms-answer-dialog footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
      .lms-answer-dialog button { color: inherit; font: inherit; font-weight: 600; cursor: pointer;
        padding: 7px 12px; border: 1px solid #334155; border-radius: 7px; background: #1e293b; }
      .lms-answer-dialog button[type=submit]:not([formmethod]) { background: #0369a1; border-color: #0369a1; }
      .lms-answer-dialog button:disabled { opacity: .6; cursor: wait; }
      .lms-answer-dialog :focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
    `;
    const dialog = document.createElement("dialog");
    dialog.className = "lms-answer-dialog";
    dialog.setAttribute("aria-labelledby", "lms-answer-import-title");
    dialog.innerHTML = `
      <h1 id="lms-answer-import-title">Nhập kho đáp án</h1>
      <p>Gộp đáp án từ file JSON vào kho trên trình duyệt.</p>
      <form>
        <label for="lms-answer-import-file">File answers.json</label>
        <input id="lms-answer-import-file" type="file" accept=".json,application/json" required autofocus>
        <output aria-live="polite"></output>
        <footer>
          <button type="submit" formmethod="dialog" formnovalidate>Hủy</button>
          <button type="submit">Nhập đáp án</button>
        </footer>
      </form>
    `;
    container.append(style, dialog);

    const form = dialog.querySelector("form");
    const file = dialog.querySelector("input");
    const message = dialog.querySelector("output");
    const submit = dialog.querySelector("button:not([formmethod])");
    button.addEventListener("click", () => {
      if (!submit.disabled) {
        form.reset();
        message.textContent = "";
      }
      dialog.showModal();
    });
    form.addEventListener("submit", async (event) => {
      if (event.submitter?.formMethod === "dialog") return;
      event.preventDefault();
      if (submit.disabled || !file.files[0]) return;
      submit.disabled = true;
      message.textContent = "";
      try {
        const text = await file.files[0].text();
        let bank;
        try {
          bank = JSON.parse(text);
        } catch {
          throw new Error("Không đọc được JSON. Hãy chọn file xuất từ Tải Answers.");
        }
        const result = await sendBg({ type: "LMS_BD_ANSWERS_IMPORT", bank });
        if (!result?.ok) throw new Error(result?.error || "Không nhập được kho đáp án.");
        dialog.close();
        onImported(result);
      } catch (error) {
        message.textContent = error.message;
      } finally {
        submit.disabled = false;
      }
    });
  };
})();
