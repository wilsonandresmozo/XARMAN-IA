import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import MiniApp from "./MiniApp";
import "./styles.css";

const params = new URLSearchParams(window.location.search);
const isMini = params.has("mini");
if (isMini) {
  document.title = "XARMAN MINI";
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{isMini ? <MiniApp /> : <App />}</React.StrictMode>,
);
