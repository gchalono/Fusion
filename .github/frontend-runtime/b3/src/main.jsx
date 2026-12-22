import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

// B3 reference solution: filter a product list by text, case-insensitive, synced to ?q=.
const PRODUCTS = ["Desk lamp", "Floor lamp", "Standing desk", "Office chair", "Bookshelf"];

function App() {
  const [q, setQ] = useState(() => new URLSearchParams(location.search).get("q") ?? "");
  useEffect(() => {
    const url = new URL(location.href);
    if (q) url.searchParams.set("q", q); else url.searchParams.delete("q");
    history.replaceState(null, "", url);
  }, [q]);
  const shown = PRODUCTS.filter((p) => p.toLowerCase().includes(q.toLowerCase()));
  return (
    <main style={{ maxWidth: 480, margin: "0 auto", padding: 16, fontFamily: "sans-serif" }}>
      <label htmlFor="q">Filter</label>
      <input id="q" value={q} onChange={(e) => setQ(e.target.value)} style={{ display: "block", width: "100%", boxSizing: "border-box" }} />
      <ul id="list">{shown.map((p) => <li key={p}>{p}</li>)}</ul>
      <p id="count">{shown.length} shown</p>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
