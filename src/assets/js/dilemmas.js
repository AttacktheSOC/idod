// Picks a random dilemma the visitor hasn't opened yet. The only thing stored
// is which ones they've opened, in their own browser. Nothing is sent anywhere.
// Without this script the pages still work: "Give me another" goes to the next one.
const KEY = "idod-dilemmas";
const all = document.querySelector("[data-dilemmas]").dataset.dilemmas.split(" ");
const current = document.querySelector("[data-slug]")?.dataset.slug;

let opened = [];
try {
  opened = JSON.parse(localStorage.getItem(KEY)).filter((slug) => all.includes(slug));
} catch {
  // Nothing saved yet, or storage is blocked.
}
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(opened));
  } catch {
    // Storage is blocked. Repeats are fine.
  }
};

if (current && !opened.includes(current)) {
  opened.push(current);
  save();
}

// Once every one has been opened, any of the others will do.
const chooseNext = () => {
  const fresh = all.filter((slug) => !opened.includes(slug));
  const pool = fresh.length ? fresh : all.filter((slug) => slug !== current);
  return pool[Math.floor(Math.random() * pool.length)];
};
const random = document.querySelector("[data-random]");
random.href = `/dilemmas/${chooseNext()}/`;

const share = document.querySelector("[data-share]");
if (share && navigator.clipboard) {
  share.hidden = false;
  share.querySelector("button").addEventListener("click", async () => {
    const text = `I made the call. What would you do? ${share.dataset.share}`;
    const status = share.querySelector("[role=status]");
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = "Copied, and it doesn't say which one you got or what you picked.";
    } catch {
      status.textContent = `That didn't copy, so here it is: ${text}`;
    }
  });
}

const progress = document.querySelector("[data-progress]");
if (progress) {
  const forget = document.querySelector("[data-forget]");
  const show = () => {
    for (const link of document.querySelectorAll("[data-pick]")) {
      link.parentElement.classList.toggle("opened", opened.includes(link.dataset.pick));
    }
    forget.hidden = !opened.length;
    if (opened.length === all.length) progress.textContent = `You've opened all ${all.length}, but you can still get a random one.`;
    else progress.textContent = opened.length ? `You've opened ${opened.length} of ${all.length}.` : "";
  };
  show();
  forget.querySelector("button").addEventListener("click", () => {
    opened = [];
    try {
      localStorage.removeItem(KEY);
    } catch {
      // Storage is blocked, so there was nothing to forget.
    }
    random.href = `/dilemmas/${chooseNext()}/`;
    show();
    progress.textContent = "OK, that's forgotten.";
    random.focus();
  });
}
