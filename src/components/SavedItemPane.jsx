import { h } from 'preact';
import {
	useState,
	useEffect,
	useRef,
	useMemo,
	useCallback
} from 'preact/hooks';
import { memo } from 'preact/compat';
import { log } from '../utils';
import { trackEvent } from '../analytics';
import { ItemTile } from './ItemTile';
import { CollectionChip } from './CollectionChip';
import { Trans, t } from '@lingui/macro';
import { I18n } from '@lingui/react';
import { SEARCH_DEBOUNCE_MS } from '../config';

// Shared, so that items without collections always get the same prop value.
const NO_COLLECTION_IDS = [];

/**
 * Tile in the saved items list. Memoized, so that a tile re-renders only when
 * its item or the collections change, and not on every search keystroke.
 */
const SavedItemTile = memo(function SavedItemTile({
	item,
	onSelect,
	onFork,
	onRemove,
	...props
}) {
	return (
		<ItemTile
			item={item}
			onClick={() => onSelect(item)}
			onForkBtnClick={e => onFork(item, e)}
			onRemoveBtnClick={e => onRemove(item, e)}
			{...props}
		/>
	);
});

export default function SavedItemPane({
	itemsMap,
	isOpen,
	closeHandler,
	onItemSelect,
	onItemRemove,
	onItemFork,
	onExport,
	mergeImportedItems,
	collections,
	activeCollectionId,
	onCollectionSelect,
	onCollectionCreate,
	onCollectionRename,
	onCollectionDelete,
	onAddItemToCollection,
	onRemoveItemFromCollection
}) {
	const [items, setItems] = useState([]);
	const [searchText, setSearchText] = useState('');
	const [isCreatingCollection, setIsCreatingCollection] = useState(false);
	const [newCollectionName, setNewCollectionName] = useState('');
	const searchInputRef = useRef();
	const searchTimerRef = useRef();

	// Latest handler props. The parent passes new functions on every render, so
	// tiles get stable wrappers that call these instead.
	const handlerPropsRef = useRef();
	handlerPropsRef.current = {
		onItemSelect,
		onItemRemove,
		onItemFork,
		onAddItemToCollection,
		onRemoveItemFromCollection
	};

	useEffect(() => {
		if (!itemsMap) return;
		let newItems = Object.values(itemsMap);

		// Filter by active collection
		if (activeCollectionId && collections && collections[activeCollectionId]) {
			const collectionItemIds = collections[activeCollectionId].items || [];
			newItems = newItems.filter(item => collectionItemIds.includes(item.id));
		}

		newItems.sort(function (a, b) {
			return b.updatedOn - a.updatedOn;
		});
		setItems(newItems);
	}, [itemsMap, activeCollectionId, collections]);

	useEffect(() => {
		// Opening
		if (isOpen) {
			searchInputRef.current.value = '';
			searchInputRef.current.focus();
			clearTimeout(searchTimerRef.current);
			setSearchText('');
		}
	}, [isOpen]);

	useEffect(() => () => clearTimeout(searchTimerRef.current), []);

	const filteredItems = useMemo(() => {
		// No need to render tiles while the pane is closed
		if (!isOpen) {
			return [];
		}
		if (!searchText) {
			return items;
		}
		return items.filter(
			item => item.title.toLowerCase().indexOf(searchText) !== -1
		);
	}, [isOpen, items, searchText]);

	// Collection IDs of each item, by item ID
	const itemCollectionIdsMap = useMemo(() => {
		const map = {};
		Object.keys(collections || {}).forEach(cId => {
			const collectionItemIds = collections[cId].items;
			if (!Array.isArray(collectionItemIds)) return;
			collectionItemIds.forEach(itemId => {
				map[itemId] = map[itemId] || [];
				if (!map[itemId].includes(cId)) {
					map[itemId].push(cId);
				}
			});
		});
		return map;
	}, [collections]);

	const sortedCollections = useMemo(
		() =>
			Object.values(collections || {}).sort((a, b) =>
				a.name.localeCompare(b.name)
			),
		[collections]
	);

	function onCloseIntent() {
		closeHandler();
	}
	const itemClickHandler = useCallback(item => {
		handlerPropsRef.current.onItemSelect(item);
	}, []);
	const itemRemoveBtnClickHandler = useCallback((item, e) => {
		e.stopPropagation();
		handlerPropsRef.current.onItemRemove(item);
	}, []);
	const itemForkBtnClickHandler = useCallback((item, e) => {
		e.stopPropagation();
		handlerPropsRef.current.onItemFork(item);
	}, []);
	const addToCollectionHandler = useCallback((collectionId, itemId) => {
		handlerPropsRef.current.onAddItemToCollection(collectionId, itemId);
	}, []);
	const removeFromCollectionHandler = useCallback((collectionId, itemId) => {
		handlerPropsRef.current.onRemoveItemFromCollection(collectionId, itemId);
	}, []);
	function keyDownHandler(event) {
		if (!isOpen) {
			return;
		}

		const isCtrlOrMetaPressed = event.ctrlKey || event.metaKey;
		const isForkKeyPressed = isCtrlOrMetaPressed && event.keyCode === 70;
		const isDownKeyPressed = event.keyCode === 40;
		const isUpKeyPressed = event.keyCode === 38;
		const isEnterKeyPressed = event.keyCode === 13;

		const selectedItemElement = $('.js-saved-item-tile.selected');
		const havePaneItems = $all('.js-saved-item-tile').length !== 0;

		if ((isDownKeyPressed || isUpKeyPressed) && havePaneItems) {
			const method = isDownKeyPressed ? 'nextUntil' : 'previousUntil';

			if (selectedItemElement) {
				selectedItemElement.classList.remove('selected');
				selectedItemElement[method](
					'.js-saved-item-tile:not(.hide)'
				).classList.add('selected');
			} else {
				$('.js-saved-item-tile:not(.hide)').classList.add('selected');
			}
			$('.js-saved-item-tile.selected').scrollIntoView(false);
		}

		if (isEnterKeyPressed && selectedItemElement) {
			const item = itemsMap[selectedItemElement.dataset.itemId];
			onItemSelect(item);
			trackEvent('ui', 'openItemKeyboardShortcut');
		}

		// Fork shortcut inside saved creations panel with Ctrl/⌘ + F
		if (isForkKeyPressed) {
			event.preventDefault();
			const item = itemsMap[selectedItemElement.dataset.itemId];
			itemForkBtnClickHandler(item);
			trackEvent('ui', 'forkKeyboardShortcut');
		}
	}

	function importFileChangeHandler(e) {
		var file = e.target.files[0];

		var reader = new FileReader();
		reader.addEventListener('load', progressEvent => {
			try {
				var parsed = JSON.parse(progressEvent.target.result);
				log(parsed);
				let importItems;
				let importCollections = null;
				if (Array.isArray(parsed)) {
					// Old format: just an array of items
					importItems = parsed;
				} else if (parsed.items) {
					// New format: { items, collections }
					importItems = Array.isArray(parsed.items)
						? parsed.items
						: Object.values(parsed.items);
					importCollections = parsed.collections || null;
				} else {
					importItems = parsed;
				}
				mergeImportedItems(importItems, importCollections);
			} catch (exception) {
				log(exception);
				alert(
					i18n._(
						t`'Oops! Selected file is corrupted. Please select a file that was generated by clicking the "Export" button.`
					)
				);
			}
		});

		reader.readAsText(file, 'utf-8');
	}

	function importBtnClickHandler(e) {
		var input = document.createElement('input');
		input.type = 'file';
		input.style.display = 'none';
		input.accept = 'accept="application/json';
		document.body.appendChild(input);
		input.addEventListener('change', importFileChangeHandler);
		input.click();
		trackEvent('ui', 'importBtnClicked');
		e.preventDefault();
	}

	function searchInputHandler(e) {
		const text = e.target.value.toLowerCase().trim();
		// Filter once typing pauses, instead of on every keystroke
		clearTimeout(searchTimerRef.current);
		searchTimerRef.current = setTimeout(
			() => setSearchText(text),
			SEARCH_DEBOUNCE_MS
		);
		trackEvent('ui', 'searchInputType');
	}

	function handleCreateCollection(e) {
		e.preventDefault();
		if (newCollectionName.trim()) {
			onCollectionCreate(newCollectionName.trim());
			setNewCollectionName('');
			setIsCreatingCollection(false);
		}
	}

	const hasCollections = sortedCollections.length > 0;

	return (
		<I18n>
			{({ i18n }) => (
				<div
					id="js-saved-items-pane"
					class={`saved-items-pane ${isOpen ? 'is-open' : ''}`}
					onKeyDown={keyDownHandler}
					aria-hidden={isOpen}
				>
					<button
						onClick={onCloseIntent}
						class="btn dialog__close-btn  saved-items-pane__close-btn"
						id="js-saved-items-pane-close-btn"
						aria-label={i18n._(t`Close saved creations pane`)}
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="3.5"
							strokeLinecap="round"
							strokeLinejoin="round"
						>
							<line x1="18" y1="6" x2="6" y2="18"></line>
							<line x1="6" y1="6" x2="18" y2="18"></line>
						</svg>
					</button>
					<div
						class="flex flex-v-center"
						style="justify-content: space-between;"
					>
						<h3>
							<Trans>My Library</Trans> ({filteredItems.length})
						</h3>

						<div>
							<button
								onClick={onExport}
								class="btn btn--dark btn--dark--small hint--bottom-left hint--rounded hint--medium"
								aria-label={i18n._(
									t`Export all your creations into a single importable file.`
								)}
							>
								<Trans>Export</Trans>
							</button>
							<button
								onClick={importBtnClickHandler}
								class="btn btn--dark btn--dark--small hint--bottom-left hint--rounded hint--medium"
								aria-label={i18n._(
									t`Import your creations. Only the file that you export through the 'Export' button can be imported.`
								)}
							>
								<Trans>Import</Trans>
							</button>
						</div>
					</div>
					<form autoComplete="off" onSubmit={e => e.preventDefault()}>
						<input
							type="search"
							id="searchInput"
							ref={searchInputRef}
							class="search-input"
							onInput={searchInputHandler}
							placeholder={i18n._(t`Search your creations here...`)}
						/>
					</form>

					{/* Collections bar */}
					<div class="collections-bar">
						<button
							class={`collections-bar__chip ${!activeCollectionId ? 'collections-bar__chip--active' : ''}`}
							onClick={() => onCollectionSelect(null)}
						>
							<Trans>All</Trans>
						</button>
						{sortedCollections.map(col => (
							<CollectionChip
								key={col.id}
								collection={col}
								isActive={activeCollectionId === col.id}
								onSelect={() => onCollectionSelect(col.id)}
								onRename={newName => onCollectionRename(col.id, newName)}
								onDelete={() => onCollectionDelete(col.id)}
							/>
						))}
						{isCreatingCollection ? (
							<form
								class="collections-bar__new-form"
								onSubmit={handleCreateCollection}
							>
								<input
									type="text"
									class="collections-bar__new-input"
									value={newCollectionName}
									onInput={e => setNewCollectionName(e.target.value)}
									placeholder={i18n._(t`Collection name`)}
									ref={el => el && setTimeout(() => el.focus(), 50)}
									onBlur={() => {
										if (!newCollectionName.trim())
											setIsCreatingCollection(false);
									}}
									onKeyDown={e => {
										if (e.key === 'Escape') setIsCreatingCollection(false);
									}}
								/>
							</form>
						) : (
							<button
								class="collections-bar__add-btn hint--bottom hint--rounded"
								onClick={() => setIsCreatingCollection(true)}
								aria-label={i18n._(t`Add collection`)}
							>
								+
							</button>
						)}
					</div>

					<div id="js-saved-items-wrap" class="saved-items-pane__container">
						{!filteredItems.length && items.length ? (
							<div class="mt-1">
								<Trans>No match found.</Trans>
							</div>
						) : null}
						{filteredItems.map(item => (
							<SavedItemTile
								key={item.id}
								item={item}
								onSelect={itemClickHandler}
								onFork={itemForkBtnClickHandler}
								onRemove={itemRemoveBtnClickHandler}
								collections={collections}
								sortedCollections={sortedCollections}
								itemCollectionIds={
									itemCollectionIdsMap[item.id] || NO_COLLECTION_IDS
								}
								onAddToCollection={addToCollectionHandler}
								onRemoveFromCollection={removeFromCollectionHandler}
							/>
						))}
						{!items.length ? (
							<div class="tac">
								<h2 class="opacity--30">
									{activeCollectionId ? (
										<Trans>No items in this collection.</Trans>
									) : (
										<Trans>Nothing saved here.</Trans>
									)}
								</h2>
								<img
									style="max-width: 80%; opacity:0.4"
									src="./assets/empty.svg"
								/>
							</div>
						) : null}
					</div>
				</div>
			)}
		</I18n>
	);
}
