import { registerSidebarPinOpen } from '../../sidebar-pin-open.js';

export function event() {
    const listeners = new Set();
    return {
        addListener: listener => listeners.add(listener), removeListener: listener => listeners.delete(listener),
        emit(...args) { for (const listener of [...listeners]) listener(...args); },
        get size() { return listeners.size; }
    };
}

export function attachPinPort(store, { tabs, sender, beforeReply } = {}) {
    const { runtime } = chrome;
    const options = { sender: sender ?? { id: runtime.id, origin: runtime.getURL('').slice(0,-1), url: runtime.getURL('sidebar.html') } };
    for (const key of ['onAttached', 'onCreated', 'onUpdated', 'onDetached', 'onRemoved', 'onReplaced', 'onActivated']) chrome.tabs[key] ||= event();
    for (const key of ['onChanged', 'onMoved', 'onRemoved']) chrome.bookmarks[key] ||= event();
    chrome.windows.onFocusChanged ||= event();
    chrome.storage.onChanged ||= event();
    const getWindow = chrome.windows.get;
    chrome.windows.get = async (id, query) => ({
        focused: true, ...await getWindow(id, query),
        ...(query?.populate ? { tabs: structuredClone(tabs.filter(tab => tab.windowId === id)) } : {})
    });
    runtime.onConnect = event();
    registerSidebarPinOpen(store);
    runtime.connect = ({name}) => {
        const client = { onMessage: event(), onDisconnect: event() };
        const worker = { name, sender: options.sender, onMessage: event(), onDisconnect: event() };
        let live = true;
        client.postMessage = request => worker.onMessage.emit(structuredClone(request));
        worker.postMessage = async reply => {
            await beforeReply?.(reply);
            if (live) client.onMessage.emit(structuredClone(reply));
        };
        options.close = client.disconnect = () => {
            if (live) { live = false; worker.onDisconnect.emit(); client.onDisconnect.emit(); }
        };
        runtime.onConnect.emit(worker);
        return client;
    };
    return options;
}
