import DOMPurify from 'dompurify';
import { marked } from 'marked';
import markdown from '../../README.md?raw';
import { wiringDiagrams } from './wiring-diagrams.js';

const repositoryFiles = 'https://github.com/DevicesCoe/DivisibleWorkspaceBlueprint/blob/main/';
const repositoryReadme = new URL('README.md', repositoryFiles);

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

    const summary = document.createElement('summary');
    summary.textContent = node.textContent.trim().replace(/:$/, '');
    body = document.createElement('div');
    body.className = 'readme-section-body';
    section.append(summary, body);
    result.append(section);
  }
  return result;
}

function localDestination(container, fragment) {
  if (!fragment) return container;
  let id;
  try {
    id = decodeURIComponent(fragment.slice(1));
  } catch {
    return null;
  }
  return [...container.querySelectorAll('[id], a[name]')].find((target) =>
    target.id === 'readme-' + id || target.id === id || target.getAttribute('name') === id);
}

function followLocalLink(container, fragment) {
  const destination = localDestination(container, fragment);
  if (!destination) return;
  for (let section = destination.closest('details'); section; section = section.parentElement?.closest('details')) {
    section.open = true;
  }
  const focus = destination.matches('details') ? destination.querySelector('summary') : destination;
  if (!focus.matches('summary, [tabindex]')) focus.tabIndex = -1;
  focus.focus({ preventScroll: true });
  destination.scrollIntoView({ block: 'start' });
  if (destination === container) container.scrollTop = 0;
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
    let url;
    try {
      url = new URL(href, repositoryReadme);
    } catch {
      link.removeAttribute('href');
      continue;
    }
    link.href = wiringDiagrams['../../' + href] ?? url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (url.origin === repositoryReadme.origin && url.pathname === repositoryReadme.pathname) {
      link.addEventListener('click', (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        followLocalLink(container, url.hash);
      });
    }
  }
}

export function mountReadme(container) {
  try {
    renderReadme(container, markdown);
  } catch {
    container.textContent = 'The README could not load. Use View source on GitHub to open it.';
  }
}
