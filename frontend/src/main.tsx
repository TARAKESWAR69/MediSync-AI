import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

class AppErrorBoundary extends React.Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <main className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center gap-3 p-6 text-center text-slate-800">
          <h1 className="text-xl font-semibold">MediSync could not start</h1>
          <p className="text-sm text-slate-600">Refresh the page to try again. Your saved demo data is unchanged.</p>
          <button className="rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white" onClick={() => window.location.reload()}>
            Refresh page
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw-v2.js").catch(() => {});
  });
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("MediSync root element is missing");
const startupWindow = window as Window & { __medisyncStartupTimer?: number };
window.clearTimeout(startupWindow.__medisyncStartupTimer);
rootElement.replaceChildren();

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>
);

