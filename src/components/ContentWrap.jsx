import { h, Component } from 'preact';
import { t } from '@lingui/macro';
import { I18n } from '@lingui/react';
import CodeEditor from './CodeEditor.jsx';
import { computeHtml, computeCss, computeJs } from '../computes';
import { modes, HtmlModes, CssModes, JsModes } from '../codeModes';
import {
	log,
	writeFile,
	getCompleteHtml,
	handleModeRequirements,
	sanitizeSplitSizes
} from '../utils';
import { SplitPane } from './SplitPane.jsx';
import { trackEvent } from '../analytics';
import { Console, appendLogs, createLogBatcher } from './Console';
import CssSettingsModal from './CssSettingsModal';
import { PreviewDimension } from './PreviewDimension.jsx';
import Modal from './Modal.jsx';
import { LocalStorageKeys } from '../constants.js';
import {
	getAllAssets,
	getAssetsVersion,
	LOCAL_ASSET_PREFIX,
	replaceLocalAssetsWithDataUrls
} from '../localAssetService.js';
const minCodeWrapSize = 33;

/* global htmlCodeEl
 */

const PREVIEW_FRAME_HOST = window.location.href.includes('localhost')
	? 'http://localhost:7888'
	: `https://wbmakr.com`;

export default class ContentWrap extends Component {
	constructor(props) {
		super(props);
		this.state = {
			isConsoleOpen:
				window.localStorage.getItem(LocalStorageKeys.WAS_CONSOLE_OPEN) ===
				'true',
			isCssSettingsModalOpen: false,
			activeCodeTab: 'html',
			logs: [],
			hiddenLogCount: 0
		};

		this.updateTimer = null;
		this.logBatcher = createLogBatcher(newLogs =>
			this.setState(prevState => appendLogs(prevState, newLogs))
		);
		this.htmlMode = HtmlModes.HTML;
		this.jsMode = HtmlModes.HTML;
		this.cssMode = CssModes.CSS;
		this.jsMode = JsModes.JS;
		this.prefs = {};
		this.codeInPreview = { html: null, css: null, js: null };
		this.cmCodes = { html: props.currentItem.html, css: '', js: '' };
		this.cm = {};
		// Version of local assets last pushed to the preview's service worker.
		this.pushedAssetsVersion = null;
		this.resetPushedAssets = this.resetPushedAssets.bind(this);

		window.onMessageFromConsole = this.onMessageFromConsole.bind(this);
		window.previewException = this.previewException.bind(this);
		// `clearConsole` is on window because it gets called from inside iframe also.
		window.clearConsole = this.clearConsole.bind(this);

		this.consoleHeaderDblClickHandler =
			this.consoleHeaderDblClickHandler.bind(this);
		this.clearConsoleBtnClickHandler =
			this.clearConsoleBtnClickHandler.bind(this);
		this.toggleConsole = this.toggleConsole.bind(this);
		this.evalConsoleExpr = this.evalConsoleExpr.bind(this);
	}
	shouldComponentUpdate(nextProps, nextState) {
		return (
			this.state.isConsoleOpen !== nextState.isConsoleOpen ||
			this.state.isCssSettingsModalOpen !== nextState.isCssSettingsModalOpen ||
			this.state.logs !== nextState.logs ||
			this.state.codeSplitSizes !== nextState.codeSplitSizes ||
			this.state.mainSplitSizes !== nextState.mainSplitSizes ||
			this.state.activeCodeTab !== nextState.activeCodeTab ||
			this.props.currentLayoutMode !== nextProps.currentLayoutMode ||
			this.props.currentItem !== nextProps.currentItem ||
			this.props.prefs !== nextProps.prefs ||
			this.props.multiplayerSession !== nextProps.multiplayerSession
		);
	}
	componentDidUpdate() {
		// log('🚀', 'didupdate', this.props.currentItem);
		// if (this.isValidItem(this.props.currentItem)) {
		// this.refreshEditor();
		// }
	}
	componentDidMount() {
		this.props.onRef(this);

		this.frameInitialLoadPromise = new Promise(resolve => {
			this.frame.addEventListener('load', resolve, { once: true });
		});

		// Listen for logs from preview frame
		window.addEventListener('message', e => {
			if (e.data && e.data.logs) {
				this.onMessageFromConsole(...e.data.logs);
			}
		});

		// The service worker's cache is shared with other Web Maker tabs, which may
		// have changed the assets. So push them again on coming back.
		window.addEventListener('focus', this.resetPushedAssets);
	}
	componentWillUnmount() {
		window.removeEventListener('focus', this.resetPushedAssets);
	}

	onHtmlCodeChange(editor, change) {
		this.cmCodes.html = editor.getValue();
		this.props.onCodeChange(
			'html',
			this.cmCodes.html,
			change.origin !== 'setValue'
		);
		this.onCodeChange(editor, change);
	}
	onCssCodeChange(editor, change) {
		this.cmCodes.css = editor.getValue();
		this.props.onCodeChange(
			'css',
			this.cmCodes.css,
			change.origin !== 'setValue'
		);
		this.onCodeChange(editor, change);
	}
	onJsCodeChange(editor, change) {
		this.cmCodes.js = editor.getValue();
		this.props.onCodeChange(
			'js',
			this.cmCodes.js,
			change.origin !== 'setValue'
		);
		this.onCodeChange(editor, change);
	}
	onCodeChange(editor, change) {
		clearTimeout(this.updateTimer);

		this.updateTimer = setTimeout(() => {
			// This is done so that multiple simultaneous setValue don't trigger too many preview refreshes
			// and in turn too many file writes on a single file (eg. preview.html).
			if (change.origin !== 'setValue') {
				this.setPreviewContent();

				// Track when people actually are working.
				trackEvent.previewCount = (trackEvent.previewCount || 0) + 1;
				if (trackEvent.previewCount === 4) {
					trackEvent('fn', 'usingPreview');
				}
			}
		}, this.props.prefs.previewDelay);
	}

	/**
	 * Makes the next preview push all local assets to the service worker again.
	 */
	resetPushedAssets() {
		this.pushedAssetsVersion = null;
	}

	pushLocalAssetsToSW() {
		if (window.IS_EXTENSION) return;
		const talkFrame = document.getElementById('talkFrame');
		if (!talkFrame || !talkFrame.contentWindow) return;

		// The service worker keeps the assets it gets. Push only if they changed.
		const assetsVersion = getAssetsVersion();
		if (this.pushedAssetsVersion === assetsVersion) return;
		this.pushedAssetsVersion = assetsVersion;

		getAllAssets().then(assets => {
			if (!assets.length) return;
			const assetObj = {};
			assets.forEach(asset => {
				assetObj[LOCAL_ASSET_PREFIX + asset.name] = asset.blob;
			});
			talkFrame.contentWindow.postMessage(assetObj, '*');
		});
	}

	async createPreviewFile(html, css, js) {
		this.pushLocalAssetsToSW();

		const shouldInlineJs = true;
		var contents = getCompleteHtml(
			html,
			css,
			shouldInlineJs ? js : null,
			this.props.currentItem
		);

		// In extension mode, replace /local/ URLs with data URLs
		// since there's no service worker to serve them
		if (window.IS_EXTENSION) {
			contents = await replaceLocalAssetsWithDataUrls(contents);
		}

		// Track if people have written code.
		if (!trackEvent.hasTrackedCode && (html || css || js)) {
			trackEvent('fn', 'hasCode');
			trackEvent.hasTrackedCode = true;
		}

		if (this.detachedWindow) {
			log('✉️ Sending message to detached window');
			this.detachedWindow.postMessage({ contents }, '*');
		} else {
			// Only the latest contents matter. If a frame refresh is already in flight,
			// its onload will write these contents instead of the older ones.
			this.pendingFrameContents = contents;
			if (this.frameRefreshPromise) {
				return;
			}

			if (this.hasWrittenToFrame) {
				// Refresh the frame so that all JS from the previous run is cleared.
				this.frameRefreshPromise = new Promise(resolve => {
					this.frame.onload = resolve;
				});
				this.frame.src = this.frame.src;
			} else {
				// Frame hasn't run any user code yet. No need to refresh it, just wait
				// for its initial load.
				this.frameRefreshPromise = this.frameInitialLoadPromise;
			}
			this.hasWrittenToFrame = true;

			this.frameRefreshPromise.then(() => {
				this.frameRefreshPromise = null;
				log('sending PM');
				this.frame.contentWindow.postMessage(
					{ contents: this.pendingFrameContents },
					'*'
				);
			});
		}
	}
	cleanupErrors(lang) {
		this.cm[lang].clearGutter('error-gutter');
	}

	showErrors(lang, errors) {
		this.cm[lang].showErrors(errors);
	}

	/**
	 * Generates the preview from the current code.
	 * @param {boolean} isForced Should refresh everything without any check or not
	 * @param {boolean} isManual Is this a manual preview request from user?
	 */
	setPreviewContent(isForced, isManual) {
		if (!isManual) {
			let autoPreview =
				window.forcedSettings.autoPreview !== undefined
					? window.forcedSettings.autoPreview
					: this.props.prefs.autoPreview;
			if (!autoPreview) {
				return;
			}
		}

		if (!this.props.prefs.preserveConsoleLogs) {
			this.clearConsole();
		}
		this.cleanupErrors('html');
		this.cleanupErrors('css');
		this.cleanupErrors('js');

		var currentCode = {
			html: this.cmCodes.html,
			css: this.cmCodes.css,
			js: this.cmCodes.js
		};
		log('🔎 setPreviewContent', isForced);
		const targetWindow = this.detachedWindow || this.frame.contentWindow;

		const cssMode = this.props.currentItem.cssMode;
		// If just CSS was changed (and everything shudn't be empty),
		// change the styles inside the iframe.
		if (
			!isForced &&
			currentCode.html === this.codeInPreview.html &&
			currentCode.js === this.codeInPreview.js
		) {
			computeCss(
				cssMode === CssModes.ACSS ? currentCode.html : currentCode.css,
				cssMode,
				this.props.currentItem.cssSettings
			).then(result => {
				if (cssMode === CssModes.ACSS) {
					this.cm.css.setValue(result.code || '');
				}

				targetWindow.postMessage(
					{ isCssOnly: true, css: result.code || '' },
					'*'
				);
			});
		} else {
			var htmlPromise = computeHtml(
				currentCode.html,
				this.props.currentItem.htmlMode
			);
			var cssPromise = computeCss(
				cssMode === CssModes.ACSS ? currentCode.html : currentCode.css,
				cssMode,
				this.props.currentItem.cssSettings
			);
			var jsPromise = computeJs(
				currentCode.js,
				this.props.currentItem.jsMode,
				true,
				this.props.prefs.infiniteLoopTimeout
			);
			Promise.all([htmlPromise, cssPromise, jsPromise]).then(result => {
				if (cssMode === CssModes.ACSS) {
					this.cm.css.setValue(result[1].code || '');
				}

				this.createPreviewFile(
					result[0].code || '',
					result[1].code || '',
					result[2].code || ''
				);
				result.forEach(resultItem => {
					if (resultItem.errors) {
						this.showErrors(resultItem.errors.lang, resultItem.errors.data);
					}
				});
			});
		}

		this.codeInPreview.html = currentCode.html;
		this.codeInPreview.css = currentCode.css;
		this.codeInPreview.js = currentCode.js;
	}
	isValidItem(item) {
		return !!item.title;
	}
	handleAllModeRequirements() {
		if (!this.props.currentItem) {
			return Promise.resolve();
		}
		return Promise.all([
			handleModeRequirements(this.props.currentItem.htmlMode),
			handleModeRequirements(this.props.currentItem.cssMode),
			handleModeRequirements(this.props.currentItem.jsMode)
		]);
	}
	refreshEditor() {
		this.cmCodes.html = this.props.currentItem.html;
		this.cmCodes.css = this.props.currentItem.css;
		this.cmCodes.js = this.props.currentItem.js;
		this.cm.html.setValue(this.cmCodes.html || '');
		this.cm.css.setValue(this.cmCodes.css || '');
		this.cm.js.setValue(this.cmCodes.js || '');
		this.cm.html.refresh();
		this.cm.css.refresh();
		this.cm.js.refresh();

		this.clearConsole();

		// Set preview only when all modes are updated so that preview doesn't generate on partially
		// correct modes and also doesn't happen 3 times.
		Promise.all([
			this.updateHtmlMode(this.props.currentItem.htmlMode),
			this.updateCssMode(this.props.currentItem.cssMode),
			this.updateJsMode(this.props.currentItem.jsMode)
		]).then(() => this.setPreviewContent(true));
	}
	applyCodemirrorSettings(prefs) {
		document.documentElement.style.setProperty(
			'--code-font-size',
			`${parseInt(prefs.fontSize, 10)}px`
		);

		// Replace correct css file in LINK tags's href
		if (prefs.editorTheme) {
			window.editorThemeLinkTag.href = `./lib/codemirror/theme/${prefs.editorTheme}.css`;
		}

		window.fontStyleTag.textContent =
			window.fontStyleTemplate.textContent.replace(
				/fontname/g,
				(prefs.editorFont === 'other'
					? prefs.editorCustomFont
					: prefs.editorFont) || 'FiraCode'
			);
	}

	// Check all the code wrap if they are minimized or maximized
	updateCodeWrapCollapseStates() {
		// This is debounced!
		clearTimeout(this.updateCodeWrapCollapseStates.timeout);
		this.updateCodeWrapCollapseStates.timeout = setTimeout(() => {
			const { currentLayoutMode } = this.props;
			if (currentLayoutMode === 6) return;
			const prop =
				currentLayoutMode === 2 || currentLayoutMode === 5 ? 'width' : 'height';
			[htmlCodeEl, cssCodeEl, jsCodeEl].forEach(function (el) {
				const bounds = el.getBoundingClientRect();
				const size = bounds[prop];
				if (size < 100) {
					el.classList.add('is-minimized');
				} else {
					el.classList.remove('is-minimized');
				}
				if (el.style[prop].indexOf(`100% - ${minCodeWrapSize * 2}px`) !== -1) {
					el.classList.add('is-maximized');
				} else {
					el.classList.remove('is-maximized');
				}
			});
		}, 50);
	}

	toggleCodeWrapCollapse(codeWrapEl) {
		if (
			codeWrapEl.classList.contains('is-minimized') ||
			codeWrapEl.classList.contains('is-maximized')
		) {
			codeWrapEl.classList.remove('is-minimized');
			codeWrapEl.classList.remove('is-maximized');
			this.codeSplitInstance.setSizes([33.3, 33.3, 33.3]);
		} else {
			const id = parseInt(codeWrapEl.dataset.codeWrapId, 10);
			var arr = [
				`${minCodeWrapSize}px`,
				`${minCodeWrapSize}px`,
				`${minCodeWrapSize}px`
			];
			arr[id] = `calc(100% - ${minCodeWrapSize * 2}px)`;

			this.codeSplitInstance.setSizes(arr);
			codeWrapEl.classList.add('is-maximized');
		}
		this.updateSplits();
	}

	collapseBtnHandler(e) {
		var codeWrapParent =
			e.currentTarget.parentElement.parentElement.parentElement;
		this.toggleCodeWrapCollapse(codeWrapParent);
		trackEvent('ui', 'paneCollapseBtnClick', codeWrapParent.dataset.type);
	}
	hideCodeWrap(codeWrapEl) {
		const id = parseInt(codeWrapEl.dataset.codeWrapId, 10);

		if (codeWrapEl.classList.contains('is-minimized')) {
			codeWrapEl.classList.remove('is-minimized');
			this.codeSplitInstance.setSizes([33.3, 33.3, 33.3]);
		} else {
			const otherIndices = [0, 1, 2].filter(i => i !== id);
			var arr = [
				`${minCodeWrapSize}px`,
				`${minCodeWrapSize}px`,
				`${minCodeWrapSize}px`
			];
			// Give remaining space equally to the other two panes
			for (const i of otherIndices) {
				arr[i] = `calc(50% - ${minCodeWrapSize / 2}px)`;
			}
			this.codeSplitInstance.setSizes(arr);
		}
		this.updateCodeWrapCollapseStates();
		this.updateSplits();
	}
	hidePaneBtnHandler(e) {
		var codeWrapParent =
			e.currentTarget.parentElement.parentElement.parentElement;
		this.hideCodeWrap(codeWrapParent);
		trackEvent('ui', 'paneHideBtnClick', codeWrapParent.dataset.type);
	}
	codeWrapHeaderDblClickHandler(e) {
		if (!e.target.classList.contains('js-code-wrap__header')) {
			return;
		}
		const codeWrapParent = e.target.parentElement;
		this.toggleCodeWrapCollapse(codeWrapParent);
		trackEvent('ui', 'paneHeaderDblClick', codeWrapParent.dataset.type);
	}

	resetSplitting() {
		this.setState({
			codeSplitSizes: sanitizeSplitSizes(this.getCodeSplitSizes()),
			mainSplitSizes: sanitizeSplitSizes(this.getMainSplitSizesToApply())
		});
	}
	updateSplits(sizes) {
		// HACK: This is weird thing happening. We call `onSplitUpdate` on parent. That calculates
		// and sets sizes from the DOM on the currentItem. And then we read that size to update
		// this component's state (codeSplitSizes and mainSPlitSizes).
		// If we don't update, then some re-render will reset the pane sizes as ultimately the state
		// variables here govern the split.
		this.props.onSplitUpdate(sizes);

		// Not using setState to avoid re-render
		this.state.codeSplitSizes = this.props.currentItem.sizes;
		this.state.mainSplitSizes = this.props.currentItem.mainSizes;
	}

	// Returns the sizes of main code & preview panes.
	getMainSplitSizesToApply() {
		var mainSplitSizes;
		const { currentItem, currentLayoutMode } = this.props;
		if (currentItem && currentItem.mainSizes) {
			// For layout mode 3, main panes are reversed using flex-direction.
			// So we need to apply the saved sizes in reverse order.
			mainSplitSizes =
				currentLayoutMode === 3
					? [currentItem.mainSizes[1], currentItem.mainSizes[0]]
					: currentItem.mainSizes;
		} else {
			mainSplitSizes =
				currentLayoutMode === 5
					? [75, 25]
					: currentLayoutMode === 6
						? [60, 40]
						: [50, 50];
		}
		return mainSplitSizes;
	}

	getCodeSplitSizes() {
		if (this.props.currentItem && this.props.currentItem.sizes) {
			return this.props.currentItem.sizes;
		}
		return [33.33, 33.33, 33.33];
	}

	mainSplitDragEndHandler(sizes) {
		if (this.props.prefs.refreshOnResize) {
			// Running preview updation in next call stack, so that error there
			// doesn't affect this dragend listener.
			setTimeout(() => {
				this.setPreviewContent(true);
			}, 1);
		}
		this.updateSplits(sizes);
	}
	mainSplitDragHandler() {
		this.previewDimension.update({
			w: this.frame.clientWidth,
			h: this.frame.clientHeight
		});
	}
	codeSplitDragStart() {
		document.body.classList.add('is-dragging');
	}
	codeSplitDragEnd(sizes) {
		this.updateCodeWrapCollapseStates();
		document.body.classList.remove('is-dragging');
		this.updateSplits(sizes);
	}

	updateHtmlMode(value) {
		this.props.onCodeModeChange('html', value);
		this.props.currentItem.htmlMode = value;
		this.cm.html.setLanguage(value);
		return handleModeRequirements(value);
	}
	updateCssMode(value) {
		this.props.onCodeModeChange('css', value);
		this.props.currentItem.cssMode = value;
		this.cm.css.setOption('readOnly', modes[value].cmDisable);
		this.cm.css.setLanguage(value);
		return handleModeRequirements(value);
	}
	updateJsMode(value) {
		this.props.onCodeModeChange('js', value);
		this.props.currentItem.jsMode = value;
		this.cm.js.setLanguage(value);
		return handleModeRequirements(value);
	}
	codeModeChangeHandler(e) {
		var mode = e.target.value;
		var type = e.target.dataset.type;
		var currentMode =
			this.props.currentItem[
				type === 'html' ? 'htmlMode' : type === 'css' ? 'cssMode' : 'jsMode'
			];
		if (currentMode !== mode) {
			if (type === 'html') {
				this.updateHtmlMode(mode).then(() => this.setPreviewContent(true));
			} else if (type === 'js') {
				this.updateJsMode(mode).then(() => this.setPreviewContent(true));
			} else if (type === 'css') {
				this.updateCssMode(mode).then(() => this.setPreviewContent(true));
			}
			trackEvent('ui', 'updateCodeMode', mode);
		}
	}

	detachPreview() {
		if (this.detachedWindow) {
			this.detachedWindow.focus();
			return;
		}
		const iframeBounds = this.frame.getBoundingClientRect();
		const iframeWidth = iframeBounds.width;
		const iframeHeight = iframeBounds.height;
		document.body.classList.add('is-detached-mode');

		if (window.IS_EXTENSION) {
			this.detachedWindow = window.open(
				'./preview.html',
				'Web Maker',
				`width=${iframeWidth},height=${iframeHeight},resizable,scrollbars=yes,status=1`
			);
		} else {
			this.detachedWindow = window.open(
				`${PREVIEW_FRAME_HOST}/preview.html`,
				'Web Maker',
				`width=${iframeWidth},height=${iframeHeight},resizable,scrollbars=yes,status=1`
			);
		}

		// Trigger initial render in detached window
		setTimeout(() => {
			this.setPreviewContent(true);
		}, 1500);

		var intervalID = window.setInterval(checkWindow => {
			if (this.detachedWindow && this.detachedWindow.closed) {
				clearInterval(intervalID);
				document.body.classList.remove('is-detached-mode');
				this.detachedWindow = null;
				// Update main frame preview to get latest changes (which were not
				// getting reflected while detached window was open)
				this.setPreviewContent(true);
			}
		}, 500);
	}

	onMessageFromConsole() {
		const logs = [...arguments].map(arg => {
			if (
				arg &&
				arg.indexOf &&
				arg.indexOf('filesystem:chrome-extension') !== -1
			) {
				return arg.replace(
					/filesystem:chrome-extension.*\.js:(\d+):*(\d*)/g,
					'script $1:$2'
				);
			}
			return arg;
		});
		this.logBatcher.add(logs);
	}

	previewException(error) {
		console.error('Possible infinite loop detected.', error.stack);
		this.onMessageFromConsole('Possible infinite loop detected.', error.stack);
	}

	toggleConsole() {
		const newValue = !this.state.isConsoleOpen;
		this.setState({ isConsoleOpen: newValue });
		trackEvent('ui', 'consoleToggle');
		window.localStorage.setItem(LocalStorageKeys.WAS_CONSOLE_OPEN, newValue);
	}
	consoleHeaderDblClickHandler(e) {
		if (!e.target.classList.contains('js-console__header')) {
			return;
		}
		trackEvent('ui', 'consoleToggleDblClick');
		this.toggleConsole();
	}
	clearConsole() {
		this.logBatcher.clear();
		this.setState({ logs: [], hiddenLogCount: 0 });
	}
	clearConsoleBtnClickHandler() {
		this.clearConsole();
		trackEvent('ui', 'consoleClearBtnClick');
	}

	evalConsoleExpr(e) {
		// Clear console on CTRL + L
		if ((e.which === 76 || e.which === 12) && e.ctrlKey) {
			this.clearConsole();
			trackEvent('ui', 'consoleClearKeyboardShortcut');
		} else if (e.which === 13) {
			this.onMessageFromConsole('> ' + e.target.value);

			(this.detachedWindow || this.frame.contentWindow).postMessage(
				{ exprToEval: e.target.value },
				'*'
			);

			e.target.value = '';
			trackEvent('fn', 'evalConsoleExpr');
		}
	}
	cssSettingsBtnClickHandler() {
		this.setState({ isCssSettingsModalOpen: true });
		trackEvent('ui', 'cssSettingsBtnClick');
	}
	cssSettingsChangeHandler(settings) {
		this.props.onCodeSettingsChange('css', settings);
		this.setPreviewContent(true);
	}
	getDemoFrame(callback) {
		callback(this.frame);
	}
	editorFocusHandler(editor) {
		this.props.onEditorFocus(editor);
	}
	prettifyBtnClickHandler(codeType) {
		this.props.onPrettifyBtnClick(codeType);
	}

	render() {
		// log('contentwrap update');

		return (
			<I18n>
				{({ i18n }) => (
					<>
						{this.props.currentLayoutMode === 6 && (
							<div class="tabs-bar">
								{['html', 'css', 'js'].map(type => (
									<button
										key={type}
										class={`tabs-bar__tab ${this.state.activeCodeTab === type ? 'tabs-bar__tab--active' : ''}`}
										onClick={() => {
											this.setState({ activeCodeTab: type }, () => {
												this.cm[type]?.focus();
											});
										}}
									>
										<span class="code-wrap__header-label">
											{
												modes[this.props.currentItem[type + 'Mode'] || type]
													.label
											}
										</span>
									</button>
								))}
								<a
									class="tabs-bar__format-btn code-wrap__header-btn"
									title={i18n._(t`Format code`)}
									onClick={this.prettifyBtnClickHandler.bind(
										this,
										this.state.activeCodeTab
									)}
								>
									<svg>
										<use xlinkHref="#code-brace-icon" />
									</svg>
								</a>
							</div>
						)}
						<SplitPane
							class="content-wrap  flex  flex-grow"
							sizes={this.state.mainSplitSizes}
							minSize={150}
							style=""
							direction={
								this.props.currentLayoutMode === 2 ||
								this.props.currentLayoutMode === 6
									? 'vertical'
									: 'horizontal'
							}
							onDrag={this.mainSplitDragHandler.bind(this)}
							onDragEnd={this.mainSplitDragEndHandler.bind(this)}
						>
							<SplitPane
								class="code-side"
								id="js-code-side"
								sizes={this.state.codeSplitSizes}
								minSize={minCodeWrapSize}
								direction={
									this.props.currentLayoutMode === 2 ||
									this.props.currentLayoutMode === 5 ||
									this.props.currentLayoutMode === 6
										? 'horizontal'
										: 'vertical'
								}
								onDragStart={this.codeSplitDragStart.bind(this)}
								onDragEnd={this.codeSplitDragEnd.bind(this)}
								onSplit={splitInstance =>
									(this.codeSplitInstance = splitInstance)
								}
							>
								<div
									data-code-wrap-id="0"
									id="htmlCodeEl"
									data-type="html"
									class={`code-wrap${this.props.currentLayoutMode === 6 && this.state.activeCodeTab === 'html' ? ' code-wrap--tab-active' : ''}`}
									onTransitionEnd={this.updateCodeWrapCollapseStates.bind(this)}
								>
									<div
										class="js-code-wrap__header  code-wrap__header"
										title={i18n._(t`Double click to toggle code pane`)}
										onDblClick={this.codeWrapHeaderDblClickHandler.bind(this)}
									>
										<label
											class="btn-group"
											dropdow
											title={i18n._(t`Click to change`)}
										>
											<span id="html-editor-label" class="code-wrap__header-label">
												{modes[this.props.currentItem.htmlMode || 'html'].label}
											</span>
											<span class="caret" />
											<select
												data-type="html"
												class="js-mode-select  hidden-select"
												onChange={this.codeModeChangeHandler.bind(this)}
												value={this.props.currentItem.htmlMode}
											>
												<option value="html">HTML</option>
												<option value="markdown">Markdown</option>
												<option value="jade">Pug</option>
											</select>
										</label>
										<div class="code-wrap__header-right-options">
											{this.props.currentItem.htmlMode === HtmlModes.HTML ? (
												<a
													class="code-wrap__header-btn"
													title={i18n._(t`Format code`)}
													onClick={this.prettifyBtnClickHandler.bind(
														this,
														'html'
													)}
												>
													<svg>
														<use xlinkHref="#code-brace-icon" />
													</svg>
												</a>
											) : null}
											<a
												class="code-wrap__header-btn  code-wrap__hide-btn"
												title={i18n._(t`Minimise pane`)}
												onClick={this.hidePaneBtnHandler.bind(this)}
											/>
											<a
												class="js-code-collapse-btn  code-wrap__header-btn  code-wrap__collapse-btn"
												title={i18n._(t`Maximize pane`)}
												onClick={this.collapseBtnHandler.bind(this)}
											/>
										</div>
									</div>
									<CodeEditor
										type={
											window.forcedSettings.isMonacoEditorOn === true ||
											(this.props.prefs.isMonacoEditorOn &&
												window.forcedSettings.isMonacoEditorOn !== false)
												? 'monaco'
												: 'codemirror'
										}
										options={{
											mode: 'htmlmixed',
											labelledBy: 'html-editor-label',
											profile: 'xhtml',
											gutters: [
												'CodeMirror-linenumbers',
												'CodeMirror-foldgutter'
											],
											noAutocomplete: true,
											matchTags: { bothTags: true },
											prettier: true,
											prettierParser: 'html',
											emmet: true
										}}
										prefs={this.props.prefs}
										onChange={this.onHtmlCodeChange.bind(this)}
										ref={editor => (this.cm.html = editor)}
										onFocus={this.editorFocusHandler.bind(this)}
										yText={
											this.props.multiplayerSession?.ydoc?.getText('html') ||
											null
										}
										awareness={this.props.multiplayerSession?.awareness || null}
									/>
								</div>
								<div
									data-code-wrap-id="1"
									id="cssCodeEl"
									data-type="css"
									class={`code-wrap${this.props.currentLayoutMode === 6 && this.state.activeCodeTab === 'css' ? ' code-wrap--tab-active' : ''}`}
									onTransitionEnd={this.updateCodeWrapCollapseStates.bind(this)}
								>
									<div
										class="js-code-wrap__header  code-wrap__header"
										title={i18n._(t`Double click to toggle code pane`)}
										onDblClick={this.codeWrapHeaderDblClickHandler.bind(this)}
									>
										<label class="btn-group" title={i18n._(t`Click to change`)}>
											<span id="css-editor-label" class="code-wrap__header-label">
												{modes[this.props.currentItem.cssMode || 'css'].label}
											</span>
											<span class="caret" />
											<select
												data-type="css"
												class="js-mode-select  hidden-select"
												onChange={this.codeModeChangeHandler.bind(this)}
												value={this.props.currentItem.cssMode}
											>
												<option value="css">CSS</option>
												<option value="scss">SCSS</option>
												<option value="sass">SASS</option>
												<option value="less">LESS</option>
												<option value="stylus">Stylus</option>
												<option value="acss">Atomic CSS</option>
											</select>
										</label>
										<div class="code-wrap__header-right-options">
											{modes[this.props.currentItem.cssMode || 'css']
												.hasSettings && (
												<a
													href="#"
													id="cssSettingsBtn"
													title={i18n._(t`Atomic CSS configuration`)}
													onClick={this.cssSettingsBtnClickHandler.bind(this)}
													class="code-wrap__header-btn"
												>
													<svg>
														<use xlinkHref="#settings-icon" />
													</svg>
												</a>
											)}
											<a
												class="code-wrap__header-btn "
												title={i18n._(t`Format code`)}
												onClick={this.prettifyBtnClickHandler.bind(this, 'css')}
											>
												<svg>
													<use xlinkHref="#code-brace-icon" />
												</svg>
											</a>
											<a
												class="code-wrap__header-btn  code-wrap__hide-btn"
												title={i18n._(t`Minimise pane`)}
												onClick={this.hidePaneBtnHandler.bind(this)}
											/>
											<a
												class="js-code-collapse-btn  code-wrap__header-btn  code-wrap__collapse-btn"
												title={i18n._(t`Maximize pane`)}
												onClick={this.collapseBtnHandler.bind(this)}
											/>
										</div>
									</div>
									<CodeEditor
										type={
											window.forcedSettings.isMonacoEditorOn === true ||
											(this.props.prefs.isMonacoEditorOn &&
												window.forcedSettings.isMonacoEditorOn !== false)
												? 'monaco'
												: 'codemirror'
										}
										options={{
											mode: 'css',
											labelledBy: 'css-editor-label',
											gutters: [
												'error-gutter',
												'CodeMirror-linenumbers',
												'CodeMirror-foldgutter'
											],
											emmet: true,
											prettier: true,
											prettierParser: 'css'
										}}
										prefs={this.props.prefs}
										onChange={this.onCssCodeChange.bind(this)}
										ref={editor => (this.cm.css = editor)}
										onFocus={this.editorFocusHandler.bind(this)}
										yText={
											this.props.multiplayerSession?.ydoc?.getText('css') ||
											null
										}
										awareness={this.props.multiplayerSession?.awareness || null}
									/>
								</div>
								<div
									data-code-wrap-id="2"
									id="jsCodeEl"
									data-type="js"
									class={`code-wrap${this.props.currentLayoutMode === 6 && this.state.activeCodeTab === 'js' ? ' code-wrap--tab-active' : ''}`}
									onTransitionEnd={this.updateCodeWrapCollapseStates.bind(this)}
								>
									<div
										class="js-code-wrap__header  code-wrap__header"
										title={i18n._(t`Double click to toggle code pane`)}
										onDblClick={this.codeWrapHeaderDblClickHandler.bind(this)}
									>
										<label class="btn-group" title={i18n._(t`Click to change`)}>
											<span id="js-editor-label" class="code-wrap__header-label">
												{modes[this.props.currentItem.jsMode || 'js'].label}
											</span>
											<span class="caret" />
											<select
												data-type="js"
												class="js-mode-select  hidden-select"
												onChange={this.codeModeChangeHandler.bind(this)}
												value={this.props.currentItem.jsMode}
											>
												<option value="js">JS</option>
												<option value="coffee">CoffeeScript</option>
												<option value="es6">ES6 (Babel)</option>
												<option value="typescript">TypeScript</option>
											</select>
										</label>
										<div class="code-wrap__header-right-options">
											<a
												class="code-wrap__header-btn "
												title={i18n._(t`Format code`)}
												onClick={this.prettifyBtnClickHandler.bind(this, 'js')}
											>
												<svg>
													<use xlinkHref="#code-brace-icon" />
												</svg>
											</a>
											<a
												class="code-wrap__header-btn  code-wrap__hide-btn"
												title={i18n._(t`Minimise pane`)}
												onClick={this.hidePaneBtnHandler.bind(this)}
											/>
											<a
												class="js-code-collapse-btn  code-wrap__header-btn  code-wrap__collapse-btn"
												title={i18n._(t`Maximize pane`)}
												onClick={this.collapseBtnHandler.bind(this)}
											/>
										</div>
									</div>
									<CodeEditor
										type={
											window.forcedSettings.isMonacoEditorOn === true ||
											(this.props.prefs.isMonacoEditorOn &&
												window.forcedSettings.isMonacoEditorOn !== false)
												? 'monaco'
												: 'codemirror'
										}
										options={{
											mode: 'javascript',
											labelledBy: 'js-editor-label',
											gutters: [
												'error-gutter',
												'CodeMirror-linenumbers',
												'CodeMirror-foldgutter'
											],
											prettier: true,
											prettierParser: 'js'
										}}
										prefs={this.props.prefs}
										autoComplete={this.props.prefs.autoComplete}
										onChange={this.onJsCodeChange.bind(this)}
										ref={editor => (this.cm.js = editor)}
										onFocus={this.editorFocusHandler.bind(this)}
										yText={
											this.props.multiplayerSession?.ydoc?.getText('js') || null
										}
										awareness={this.props.multiplayerSession?.awareness || null}
									/>
									{/* Inlet(scope.cm.js); */}
								</div>
							</SplitPane>
							<div class="demo-side" id="js-demo-side" style="">
								{window.IS_EXTENSION ? (
									<iframe
										ref={el => (this.frame = el)}
										frameborder="0"
										id="demo-frame"
										src="./indexpm.html"
										allowfullscreen="true"
									/>
								) : (
									<iframe
										src={`${PREVIEW_FRAME_HOST}/preview.htm`}
										ref={el => (this.frame = el)}
										frameborder="0"
										id="demo-frame"
										sandbox="allow-same-origin allow-downloads allow-forms allow-modals allow-pointer-lock allow-popups allow-presentation allow-scripts allow-top-navigation-by-user-activation"
										allow="accelerometer; camera; encrypted-media; display-capture; geolocation; gyroscope; microphone; midi; clipboard-read; clipboard-write; web-share"
										allowpaymentrequest="true"
										allowfullscreen="true"
									/>
								)}

								{/* Hidden iframe to register service worker for offline preview support */}
								{!window.IS_EXTENSION && (
									<iframe
										src={`${PREVIEW_FRAME_HOST}/talk.html`}
										style="display:none"
										id="talkFrame"
										onLoad={this.resetPushedAssets}
									/>
								)}

								<PreviewDimension
									ref={comp => (this.previewDimension = comp)}
								/>

								<Console
									logs={this.state.logs}
									hiddenLogCount={this.state.hiddenLogCount}
									isConsoleOpen={this.state.isConsoleOpen}
									onConsoleHeaderDblClick={this.consoleHeaderDblClickHandler}
									onClearConsoleBtnClick={this.clearConsoleBtnClickHandler}
									toggleConsole={this.toggleConsole}
									onEvalInputKeyup={this.evalConsoleExpr}
								/>

								<CssSettingsModal
									show={this.state.isCssSettingsModalOpen}
									closeHandler={() =>
										this.setState({ isCssSettingsModalOpen: false })
									}
									onChange={this.cssSettingsChangeHandler.bind(this)}
									settings={this.props.currentItem.cssSettings}
									editorTheme={this.props.prefs.editorTheme}
								/>
							</div>
						</SplitPane>
					</>
				)}
			</I18n>
		);
	}
}
