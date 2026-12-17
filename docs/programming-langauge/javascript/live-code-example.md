---
sidebar_position: 1
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Live Coder Example

```jsx live
function Clock(props) {
  const [date, setDate] = useState(new Date());

  useEffect(() => {
    var timerID = setInterval(() => tick(), 1000);
    return function cleanup() {
      clearInterval(timerID);
    };
  });

  function tick() {
    setDate(new Date());
  }

  return (
    <div>
      <h2>It is {date.toLocaleTimeString()}.</h2>
    </div>
  );
}
```

## References

- [Code blocks: Interactive code editor - Docusaurus](https://docusaurus.io/docs/markdown-features/code-blocks#interactive-code-editor)
- [theme-live-codeblock - Docusaurus](https://docusaurus.io/docs/api/themes/@docusaurus/theme-live-codeblock)
- [useState - React](https://react.dev/reference/react/useState)
- [useEffect - React](https://react.dev/reference/react/useEffect)
