import DOMPurify from 'dompurify';
import { marked } from 'marked';

const repositoryFiles = 'https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/blob/main/';

function headingId(text) {
  return 'readme-' + text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

function createSections(content) {
  for (const heading of content.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    heading.id = headingId(heading.textContent);
  }

  const result = document.createDocumentFragment();
  let body = result;
  let first = true;
  for (const node of [...content.childNodes]) {
    if (node.nodeName !== 'H2') {
      body.append(node);
      continue;
    }
    const section = document.createElement('details');
    section.className = 'readme-section';
    section.id = node.id;
    section.open = first;
    first = false;

    const top = node.querySelector('a[href="#table-of-contents"]');
    top?.remove();
    const summary = document.createElement('summary');
    summary.textContent = node.textContent.trim().replace(/:$/, '');
    body = document.createElement('div');
    body.className = 'readme-section-body';
    if (top) body.append(top);
    section.append(summary, body);
    result.append(section);
  }
  return result;
}

function renderReadme(container, markdown) {
  const content = DOMPurify.sanitize(marked.parse(markdown, { async: false, gfm: true }), {
    RETURN_DOM_FRAGMENT: true,
    USE_PROFILES: { html: true },
  });
  for (const table of content.querySelectorAll('table')) {
    const wrapper = document.createElement('div');
    wrapper.className = 'readme-table';
    table.before(wrapper);
    wrapper.append(table);
  }

  container.replaceChildren(createSections(content));
  for (const link of container.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    if (href.startsWith('#')) {
      const id = 'readme-' + href.slice(1);
      link.href = '#' + id;
      link.addEventListener('click', () => {
        let section = document.getElementById(id)?.closest('details');
        while (section) {
          section.open = true;
          section = section.parentElement?.closest('details');
        }
      });
    } else {
      link.href = new URL(href, repositoryFiles).href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
  }
}

export async function loadReadme(container) {
  try {
    const response = await fetch(new URL('content/README.md', document.baseURI), {
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error('README unavailable.');
    renderReadme(container, await response.text());
  } catch {
    container.textContent = 'The README could not load. Use View on GitHub to open it.';
  }
}
