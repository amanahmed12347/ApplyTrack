export const naukri = {
  source: 'Naukri',
  host: /(^|\.)naukri\.com$/i,
  panel: 'section[class*="jd-header"], main[class*="job-details"]',
  title: 'h1[class*="jd-header-title"]',
  company: '[class*="comp-name"] a, [class*="comp-name"]',
  location: '[class*="location"]',
  description: '[class*="dang-inner-html"], [class*="styles_JDC__dang-inner-html"]',
  salary: '[class*="salary"]',
  pathId: /\/job-listings-[^/]*-(\d+)\/?$/,
}
