// Catches an error in one part of the window (a panel, a tab, a sidebar view)
// so the rest keeps working. Without it React takes the whole window down to
// blank. main.tsx puts one around everything as well.

import { Component, type ReactNode } from "react";
import { reloadWindow } from "../reload";
import "./boundary.css";

/** `name` says what stopped, at the start of a sentence. `small` fits a line; `hidden` shows nothing. */
export class Boundary extends Component<{ name: string; children: ReactNode; hidden?: boolean; small?: boolean }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? "unknown error" };
  }

  componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    console.error(`${this.props.name} stopped working:`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    if (this.props.hidden) return null; // a tab behind the front one
    if (this.props.small) {
      return (
        <button className="boundary-small" role="alert" title={String(error)} onClick={() => this.setState({ error: null })}>
          {this.props.name} stopped working. Try again
        </button>
      );
    }
    return (
      <div className="boundary" role="alert">
        <h2>{this.props.name} stopped working</h2>
        <p>Unsaved edits are kept, and come back if you reload.</p>
        <pre>{error instanceof Error ? `${error.name}: ${error.message}` : String(error)}</pre>
        <div className="boundary-buttons">
          <button className="primary" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          <button onClick={() => void reloadWindow()}>Reload window</button>
        </div>
      </div>
    );
  }
}
