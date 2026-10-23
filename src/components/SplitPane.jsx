import { h, Component } from 'preact';
import Split from 'split.js';

export class SplitPane extends Component {
	componentDidMount() {
		this.updateSplit();
	}
	componentDidUpdate(prevProps) {
		// Rebuild the split only when needed. Rebuilding on every update is costly
		// as it removes the gutters and resets the panes' sizes.
		if (this.hasGutter() && !this.hasPropsChanged(prevProps, this.props)) {
			return;
		}
		if (this.splitInstance) {
			this.splitInstance.destroy();
		}
		this.updateSplit();
	}
	componentWillUnmount() {
		this.splitInstance.destroy();
		delete this.splitInstance;
	}
	hasGutter() {
		// Check only direct children. A nested split's gutter doesn't count.
		return [...this.parent.children].some(el =>
			el.classList.contains('gutter')
		);
	}
	hasPropsChanged(a, b) {
		// Sizes going from unset to set (eg. after an item loads) is a change too.
		return (
			a.direction !== b.direction ||
			(a.sizes || []).join(',') !== (b.sizes || []).join(',')
		);
	}
	updateSplit() {
		const { children, ...options } = this.props;
		options.gutterSize = 6;

		/* eslint-disable new-cap */
		this.splitInstance = Split(Array.from(this.parent.children), options);

		if (this.parent.children.length >= 5) {
			window.splitInstance = this.splitInstance;
		}

		/* eslint-enable new-cap */

		if (this.props.onSplit) {
			this.props.onSplit(this.splitInstance);
		}
	}
	render() {
		/* eslint-disable no-unused-vars */
		const { children, ...props } = this.props;
		/* eslint-enable no-unused-vars */

		return (
			<div ref={el => (this.parent = el)} {...props}>
				{this.props.children}
			</div>
		);
	}
}
