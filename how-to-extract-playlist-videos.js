/**
 * איך לחלץ את כל הלינקים מפלייליסט ביוטיוב
 * =============================================
 * 
 * 1. פתח את עמוד הפלייליסט ביוטיוב (כתובת שנראית ככה:
 *    https://www.youtube.com/playlist?list=PLxxxxxxx)
 * 
 * 2. גלול עד הסוף! הפלייליסט טוען סרטונים בהדרגה,
 *    אז גלול עד שאין עוד סרטונים חדשים שנטענים.
 *    (אפשר ללחוץ על End במקלדת כמה פעמים)
 * 
 * 3. לחץ F12 (או קליק ימני → Inspect) → לחץ על הלשונית Console
 * 
 * 4. אם זו הפעם הראשונה - הקלד: allow pasting  ולחץ Enter
 * 
 * 5. הדבק את הקוד הבא ולחץ Enter:
 */

// --- הדבק מכאן ---

const links = [...document.querySelectorAll('ytd-playlist-video-renderer a#video-title')]
    .map(a => {
        const url = new URL(a.href, window.location.origin);
        const videoId = url.searchParams.get('v');
        return videoId ? `https://www.youtube.com/watch?v=${videoId}` : null;
    })
    .filter(url => url !== null)
    .filter((v, i, a) => a.indexOf(v) === i); // remove duplicates

console.log(`\n✅ נמצאו ${links.length} סרטונים בפלייליסט!\n\nהעתק את הטקסט הבא לקובץ links.txt:\n`);
console.log(links.join('\n'));
copy(links.join('\n'));
console.log('\n📋 הלינקים כבר הועתקו ללוח! פשוט הדבק בקובץ links.txt');

// --- עד כאן ---
