// Safe, widely-supported Unicode lookalikes (avoids missing-glyph tofu boxes across OSes)
const charOptions = {
    b: ['b', 'Ƅ', '𝐛', '𝑏', '𝒃', '𝕓', '𝖻', '𝗯', '𝘣', '𝚋'],
    o: ['o', 'ο', 'σ', '𝟶', '𝐨', '𝑜', '𝕠', '𝚘'],
    r: ['r', '𝐫', '𝑟', '𝒓', '𝕣', '𝗋', '𝗿', '𝚛'],
    e: ['e', 'ẹ', 'е', 'ҽ', 'ℯ', '𝐞', '𝑒', '𝚎'],
    d: ['d', 'ԁ', 'ⅾ', '𝐝', '𝑑', '𝒅', '𝕕', '𝖽', '𝗱', '𝚍'],
    c: ['c', 'ⅽ', '𝐜', '𝑐', '𝒄', '𝕔', '𝗰', '𝘤', '𝚌'],
    i: ['i', 'í', 'ĭ', 'ǐ', '𝐢', '𝑖', '𝚒'],
    t: ['t', '𝕥', '𝐭', '𝑡', '𝒕', '𝗍', '𝘁', '𝚝'],
    y: ['y', 'γ', 'ү', '𝐲', '𝑦', '𝒚', '𝕪', '𝘺', '𝚢']
};

const getRandomStringChar = list => list[Math.floor(Math.random() * list.length)];

const getStringOption = str =>
    [...str]
        .map(char => (charOptions[char] ? getRandomStringChar(charOptions[char]) : char))
        .join('');

export const animateStringChange = (originalString, iterationsNumber, cb) => {
    let remaining = Math.floor(iterationsNumber);
    let timerId = 0;
    let cancelled = false;

    const step = () => {
        if (cancelled) return;
        remaining -= 1;
        if (remaining <= 0) {
            cb(originalString);
            return;
        }
        cb(getStringOption(originalString));
        timerId = setTimeout(step, 200);
    };

    step();

    return () => {
        cancelled = true;
        if (timerId) clearTimeout(timerId);
        cb(originalString);
    };
};
