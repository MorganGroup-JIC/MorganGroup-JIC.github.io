# Morgan Group website

The landing page for the Morgan Group at the John Innes Centre, published with GitHub Pages at <https://morgangroup-jic.github.io/>.

## Adding a tool

Each tool's card comes from the `TOOLS` list near the bottom of `index.html`. To add one, copy an entry and change its fields:

```js
{
  name: "MyTool",
  description: "One or two sentences on what it does.",
  tags: ["Imaging"],
  site: "https://morgangroup-jic.github.io/MyTool/",   // the tool's GitHub Pages URL
  repo: "https://github.com/MorganGroup-JIC/MyTool",
},
```

A repo in this organisation with GitHub Pages turned on is published at `https://morgangroup-jic.github.io/<RepoName>/`.

Commit and push to `main`. The site updates within a minute or two.
