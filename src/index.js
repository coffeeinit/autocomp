// src/autocomp.js

let nextId = 0;

const defaults = {
    debounce: 150,
    minLength: 1,
    maxResults: 50,
    autoSelect: true,
    selectOnTab: false,
    onQuery: null,
    onRender: null,
    onSelect: null,
    onError: null
};

function element(properties) {
    return Object.assign(document.createElement("div"), properties);
}

export function autocomp(el, options = {}) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
        throw new TypeError("autocomp requires an input or textarea");
    }

    const opt = { ...defaults, ...options };

    if (typeof opt.onQuery !== "function") {
        throw new TypeError("onQuery must be a function");
    }

    const id = `autocomp-${++nextId}`;

    let box = null;
    let items = [];
    let current = -1;
    let value = el.value;
    let timer = null;
    let version = 0;
    let controller = null;
    let destroyed = false;
    let composing = false;

    const listeners = new AbortController();
    const signal = listeners.signal;

    el.autocomplete = "off";
    el.setAttribute("role", "combobox");
    el.setAttribute("aria-autocomplete", "list");
    el.setAttribute("aria-haspopup", "listbox");
    el.setAttribute("aria-expanded", "false");

    el.addEventListener("input", handleInput, { signal });
    el.addEventListener("keydown", handleKeydown, { signal });

    el.addEventListener("compositionstart", () => {
        composing = true;
        clearTimeout(timer);
    }, { signal });

    el.addEventListener("compositionend", () => {
        composing = false;
        scheduleQuery();
    }, { signal });

    el.addEventListener("blur", () => {
        queueMicrotask(() => {
            if (document.activeElement !== el) close();
        });
    }, { signal });

    function handleInput() {
        if (!composing) scheduleQuery();
    }

    function handleKeydown(e) {
        if (composing || e.isComposing || e.keyCode === 229) return;

        switch (e.key) {
            case "ArrowDown":
                e.preventDefault();
                if (box) navigate(1);
                else scheduleQuery(true);
                break;

            case "ArrowUp":
                e.preventDefault();
                if (box) navigate(-1);
                else scheduleQuery(true);
                break;

            case "Enter":
                if (box && current >= 0) {
                    e.preventDefault();
                    select(current);
                }
                break;

            case "Escape":
                if (box) {
                    e.preventDefault();
                    close();
                }
                break;

            case "Tab":
                if (box) {
                    if (opt.selectOnTab && current >= 0) {
                        select(current);
                    } else {
                        close();
                    }
                }
                break;
        }
    }

    function scheduleQuery(immediate = false) {
        if (destroyed) return;

        value = el.value;

        clearTimeout(timer);
        controller?.abort();

        controller = null;

        const requestVersion = ++version;

        if (value.trim().length < opt.minLength) {
            close();
            return;
        }

        timer = setTimeout(
            () => query(requestVersion),
            immediate ? 0 : Math.max(0, opt.debounce)
        );
    }

    async function query(requestVersion) {
        const request = new AbortController();
        controller = request;

        try {
            const results = await opt.onQuery(value, {
                signal: request.signal
            });

            if (
                destroyed ||
                requestVersion !== version ||
                request.signal.aborted
            ) return;

            if (!Array.isArray(results)) {
                throw new TypeError("onQuery must return an array");
            }

            items = results.slice(0, Math.max(0, opt.maxResults));

            if (!items.length) {
                close();
                return;
            }

            current = opt.autoSelect ? 0 : -1;
            render();

        } catch (error) {
            if (
                destroyed ||
                requestVersion !== version ||
                error.name === "AbortError"
            ) return;

            close();
            opt.onError?.(error);
        }
    }

    function createBox() {
        box = element({
            id,
            className: "autocomp",
            role: "listbox",
            ariaLabel: "Suggestions",
            popover: "auto"
        });

        Object.assign(box.style, {
            position: "fixed",
            inset: "auto",
            margin: "0",
            padding: "0",
            boxSizing: "border-box",
            overflowY: "auto",
            overflowX: "hidden"
        });

        box.addEventListener("beforetoggle", e => {
            if (e.newState === "closed" && box === e.target) {
                cleanup();
            }
        });

        box.addEventListener("pointerdown", e => {
            e.preventDefault();
        });

        el.after(box);
        box.showPopover();

        el.setAttribute("aria-controls", id);
        el.setAttribute("aria-expanded", "true");

        window.addEventListener("scroll", position, true);
        window.addEventListener("resize", position);

        position();
    }

    function render() {
        if (!box) createBox();

        const fragment = document.createDocumentFragment();

        items.forEach((item, index) => {
            const option = element({
                id: `${id}-${index}`,
                className: "autocomp-item",
                role: "option"
            });

            option.setAttribute(
                "aria-selected",
                String(index === current)
            );

            if (opt.onRender) {
                const content = opt.onRender(item);

                if (content instanceof Node) {
                    option.appendChild(content);
                }
            } else {
                option.textContent = String(item);
            }

            option.addEventListener("click", () => select(index));

            fragment.appendChild(option);
        });

        box.replaceChildren(fragment);
        updateActive();
        position();
    }

    function updateActive() {
        if (!box) return;

        [...box.children].forEach((option, index) => {
            const selected = index === current;

            option.classList.toggle("autocomp-sel", selected);
            option.setAttribute("aria-selected", String(selected));
        });

        if (current >= 0 && box.children[current]) {
            el.setAttribute(
                "aria-activedescendant",
                box.children[current].id
            );
        } else {
            el.removeAttribute("aria-activedescendant");
        }
    }

    function navigate(direction) {
        if (!items.length || !box) return;

        current = current < 0
            ? (direction > 0 ? 0 : items.length - 1)
            : (current + direction + items.length) % items.length;

        updateActive();

        box.children[current]?.scrollIntoView({
            block: "nearest"
        });
    }

    function select(index) {
        if (index < 0 || index >= items.length) return;

        const item = items[index];

        try {
            const result = opt.onSelect
                ? opt.onSelect(item, items)
                : item;

            if (result != null) {
                el.value = String(result);
            }

            value = el.value;

            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));

            close();

        } catch (error) {
            opt.onError?.(error);
        }
    }

    function position() {
        if (!box?.isConnected) return;

        const rect = el.getBoundingClientRect();
        const viewportWidth = document.documentElement.clientWidth;
        const viewportHeight = window.innerHeight;

        const width = Math.min(rect.width, viewportWidth);
        const below = viewportHeight - rect.bottom;
        const above = rect.top;

        const openAbove = below < 200 && above > below;

        Object.assign(box.style, {
            width: `${width}px`,
            left: `${Math.max(0, Math.min(rect.left, viewportWidth - width))}px`,
            top: openAbove ? "auto" : `${rect.bottom}px`,
            bottom: openAbove ? `${viewportHeight - rect.top}px` : "auto",
            maxHeight: `${Math.max(0, openAbove ? above : below)}px`
        });
    }

    function cleanup() {
        window.removeEventListener("scroll", position, true);
        window.removeEventListener("resize", position);

        el.setAttribute("aria-expanded", "false");
        el.removeAttribute("aria-controls");
        el.removeAttribute("aria-activedescendant");

        const oldBox = box;

        box = null;
        items = [];
        current = -1;

        oldBox?.remove();
    }

    function close() {
        clearTimeout(timer);

        version++;

        controller?.abort();
        controller = null;

        cleanup();
    }

    function destroy() {
        if (destroyed) return;

        close();
        destroyed = true;
        listeners.abort();

        el.removeAttribute("role");
        el.removeAttribute("aria-autocomplete");
        el.removeAttribute("aria-haspopup");
        el.removeAttribute("aria-expanded");
    }

    return {
        close,
        destroy,
        refresh: () => scheduleQuery(true)
    };
}

export default autocomp;