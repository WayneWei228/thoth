{
  let l = new URLSearchParams(location.search).get('look');
  if (l !== 'website' && l !== 'original') {
    try {
      l = localStorage.getItem('thoth.look');
    } catch {
      l = null;
    }
  }
  if (l === 'website') document.documentElement.classList.add('website');
}
