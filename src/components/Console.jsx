import { h, Component } from 'preact';
import { Inspector, chromeDark, chromeLight } from 'react-inspector';
import { Trans, t, NumberFormat } from '@lingui/macro';
import { I18n } from '@lingui/react';
import { PureComponent } from 'preact/compat';
import { HStack } from './Stack.jsx';
import { CONSOLE_MAX_LOGS, CONSOLE_LOG_FLUSH_DELAY_MS } from '../config';

let lastLogId = 0;

/**
 * Returns the new console state with `newLogs` appended. Keeps at most
 * CONSOLE_MAX_LOGS entries and counts the dropped ones in `hiddenLogCount`.
 * @param {object} prevState State having `logs` & `hiddenLogCount`
 * @param {array} newLogs Array of logs, each being the args of a console call
 */
export function appendLogs(prevState, newLogs) {
	const logs = [
		...prevState.logs,
		...newLogs.map(args => ({ id: ++lastLogId, args }))
	];
	const overflowCount = logs.length - CONSOLE_MAX_LOGS;
	if (overflowCount <= 0) {
		return { logs };
	}
	return {
		logs: logs.slice(overflowCount),
		hiddenLogCount: (prevState.hiddenLogCount || 0) + overflowCount
	};
}

/**
 * Collects logs and calls `onFlush` with all of them together, so that a burst
 * of logs causes a single render.
 * @param {function} onFlush Called with the array of collected logs
 */
export function createLogBatcher(onFlush) {
	let pendingLogs = [];
	let timer = null;
	return {
		add(logs) {
			pendingLogs.push(logs);
			if (timer) {
				return;
			}
			timer = setTimeout(() => {
				const batch = pendingLogs;
				pendingLogs = [];
				timer = null;
				onFlush(batch);
			}, CONSOLE_LOG_FLUSH_DELAY_MS);
		},
		clear() {
			clearTimeout(timer);
			timer = null;
			pendingLogs = [];
		}
	};
}

class LogRow extends Component {
	shouldComponentUpdate() {
		return false;
	}
	render() {
		const isLightTheme = document.body.classList.contains('light-theme');
		const baseTheme = isLightTheme ? chromeLight : chromeDark;
		const theme = {
			...baseTheme,
			...{
				BASE_FONT_SIZE: '20px',
				TREENODE_FONT_SIZE: '20px'
			}
		};

		// All arguments of a single console call go on one row, like browsers.
		// Top-level strings are printed as plain text (without quotes).
		return (
			<li class="console__row">
				<HStack gap="1ch" align="flex-start" wrap>
					{this.props.args.map(arg =>
						typeof arg === 'string' ? (
							<span class="console__string">{arg}</span>
						) : (
							<Inspector theme={theme} data={arg} />
						)
					)}
				</HStack>
			</li>
		);
	}
}

export class Console extends PureComponent {
	constructor(props) {
		super(props);
		this.mouseMoveHandler = this.mouseMoveHandler.bind(this);
	}
	componentDidUpdate(previousProps) {
		if (this.props.logs !== previousProps.logs) {
			// Scroll down after new log dom is inserted
			setTimeout(() => {
				this.logContainerEl.scrollTop = this.logContainerEl.scrollHeight;
			}, 1);
		}
	}
	componentWillUnmount() {
		this.endDragging();
	}

	endDragging() {
		if (!this.isDragging) {
			return;
		}

		this.isDragging = false;
		window.consoleEl.style.transition = this.savedTransition;
		window.removeEventListener('mousemove', this.mouseMoveHandler);
		window.removeEventListener('mouseup', this.mouseUpHandler);
	}
	mouseDownHandler(e) {
		if (!this.props.isConsoleOpen) {
			return true;
		}
		this.isDragging = true;
		this.startY = e.pageY;
		this.startHeight = window.consoleEl.getBoundingClientRect().height;
		this.savedTransition = window.getComputedStyle(window.consoleEl).transition;
		window.consoleEl.style.transition = 'none';

		window.addEventListener('mousemove', this.mouseMoveHandler);
		window.addEventListener('mouseup', this.mouseUpHandler);
	}
	mouseUpHandler() {
		this.endDragging();
	}

	mouseMoveHandler(e) {
		if (!this.isDragging) return true;
		const newHeight = this.startHeight + (this.startY - e.pageY);
		window.consoleEl.style.height = `${newHeight}px`;
	}

	render() {
		const {
			logs,
			hiddenLogCount,
			isConsoleOpen,
			onConsoleHeaderDblClick,
			onClearConsoleBtnClick,
			toggleConsole,
			onEvalInputKeyup
		} = this.props;

		return (
			<I18n>
				{({ i18n }) => (
					<div
						id="consoleEl"
						class={`console ${isConsoleOpen ? '' : 'is-minimized'}`}
					>
						<div id="consoleLogEl" class="console__log">
							<div
								class="js-console__header  code-wrap__header"
								title={i18n._(t`Double click to toggle console`)}
								onDblClick={onConsoleHeaderDblClick}
								onMouseDown={this.mouseDownHandler.bind(this)}
								onMouseUp={this.mouseUpHandler.bind(this)}
							>
								<span class="code-wrap__header-label">
									<Trans>Console</Trans>
									<span class="count-label">
										<NumberFormat value={logs.length + (hiddenLogCount || 0)} />
									</span>
								</span>
								<div class="code-wrap__header-right-options">
									<a
										class="code-wrap__header-btn"
										title={i18n._(t`Clear console (CTRL + L)`)}
										onClick={onClearConsoleBtnClick}
									>
										<svg>
											<use xlinkHref="#cancel-icon" />
										</svg>
									</a>
									<a
										class="code-wrap__header-btn  code-wrap__hide-btn"
										title={i18n._(t`Toggle console`)}
										onClick={toggleConsole}
										data-testid="toggleConsole"
									/>
								</div>
							</div>
							<ul
								class="console__items"
								ref={el => {
									this.logContainerEl = el;
								}}
								data-testid="consoleItems"
							>
								{hiddenLogCount ? (
									<li class="console__row console__hidden-logs">
										<Trans>{hiddenLogCount} older logs hidden</Trans>
									</li>
								) : null}
								{logs.map(log => (
									<LogRow key={log.id} args={log.args} />
								))}
							</ul>
						</div>
						<div
							id="consolePromptEl"
							class="console__prompt flex flex-v-center flex-shrink-0"
							inert={!isConsoleOpen}
						>
							<svg width="18" height="18" fill="#346fd2">
								<use xlinkHref="#chevron-icon" />
							</svg>
							<input
								aria-label={i18n._(t`Console input`)}
								tabIndex={isConsoleOpen ? 0 : -1}
								onKeyUp={onEvalInputKeyup}
								class="console-exec-input"
							/>
						</div>
					</div>
				)}
			</I18n>
		);
	}
}
