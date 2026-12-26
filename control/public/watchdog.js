// Open developer tools stop a worker at `debugger`, and nothing else does. See protect-core.js.
onmessage = () => { postMessage('before'); debugger; postMessage('after'); };
