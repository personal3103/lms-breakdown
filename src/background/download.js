chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== "answer-download" || sender.id !== chrome.runtime.id || sender.tab) return;
  if (message.revoke) {
    URL.revokeObjectURL(message.revoke);
  } else if (typeof message.text === "string") {
    const url = URL.createObjectURL(new Blob([message.text], { type: "application/json;charset=utf-8" }));
    respond({ url });
  }
});
