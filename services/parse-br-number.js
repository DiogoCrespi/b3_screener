const scales = {
    k: 1e3, mil: 1e3,
    m: 1e6, milhao: 1e6, milhoes: 1e6,
    b: 1e9, bilhao: 1e9, bilhoes: 1e9,
    t: 1e12, trilhao: 1e12, trilhoes: 1e12
};

function parseBrazilianNumber(value) {
    const text = String(value ?? '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/\u2212/g, '-').trim();
    const match = text.match(/^(?:r\$\s*)?([+-]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?)\s*(%|k|mil|m|milhao|milhoes|b|bilhao|bilhoes|t|trilhao|trilhoes)?$/);
    if (!match) return null;

    const amount = Number(match[1].replace(/\./g, '').replace(',', '.')) * (scales[match[2]] ?? 1);
    return Number.isFinite(amount) ? amount : null;
}

module.exports = { parseBrazilianNumber };
