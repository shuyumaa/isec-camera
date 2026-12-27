// Open developer tools stop a worker at `debugger`, and nothing else does. See protect-core.js.
// oxlint-disable-next-line no-debugger
onmessage = () => { postMessage('before'); debugger; postMessage('after'); };
