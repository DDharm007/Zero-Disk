import { Component, type ErrorInfo, type ReactNode } from "react";

type BoundaryProps = {
  children: ReactNode;
};

type BoundaryState = {
  message: string | null;
};

export class AppErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { message: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { message: error.message || "The interface hit an unexpected error." };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("ZeroDisk interface error", error, info.componentStack);
  }

  render() {
    if (this.state.message) {
      return (
        <div className="flex h-full items-center justify-center bg-canvas px-6 text-ink">
          <div className="max-w-md border border-line bg-panel p-6">
            <p className="text-sm text-muted">ZeroDisk stopped this view</p>
            <p className="mt-2 text-base">{this.state.message}</p>
            <button
              className="mt-5 border border-line px-3 py-1.5 text-sm hover:border-accent"
              onClick={() => window.location.reload()}
              type="button"
            >
              Reload
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
