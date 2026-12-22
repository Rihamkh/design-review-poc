import { Component } from 'react'
import type { ReactNode } from 'react'

interface Props {
  children: ReactNode
}

interface State {
  message: string | null
}

export default class PreviewErrorBoundary extends Component<Props, State> {
  state: State = { message: null }

  static getDerivedStateFromError(error: unknown): State {
    return { message: error instanceof Error ? error.message : String(error) }
  }

  render() {
    if (this.state.message === null) return this.props.children

    return (
      <div className="review-issue" role="alert">
        <p className="review-issue__title">This component failed to render</p>
        <p>{this.state.message}</p>
      </div>
    )
  }
}
