import { strToU8, zipSync } from 'fflate';

type Sheet = {
    title: string; scope: string; note: string;
    headers: string[];
    rows: (string | number | null)[][];
};

// One fixed nine-column Open XML sheet. All user-supplied values are inline
// text cells. There are no formula, hyperlink or external relationship parts.
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
const parts = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/xl/workbook.xml" ContentType="${MIME}sheet.main+xml"/>
        <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${MIME}worksheet+xml"/>
        <Override PartName="/xl/styles.xml" ContentType="${MIME}styles+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${PKG}">
        <Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${MAIN}" xmlns:r="${REL}">
        <sheets><sheet name="Agents" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PKG}">
        <Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/>
    </Relationships>`,
};

const styles = {
    // Font, fill, number format and alignment. Format 46 is elapsed [h]:mm:ss.
    normal: [0, 0, 0, 'general'],
    title: [1, 2, 0, 'left'],
    scope: [2, 3, 0, 'left'],
    note: [3, 3, 0, 'left'],
    header: [4, 4, 0, 'center'],
    activeHeader: [4, 5, 0, 'center'],
    resolvedHeader: [4, 6, 0, 'center'],
    name: [2, 0, 0, 'left'],
    count: [0, 0, 3, 'center'],
    active: [5, 7, 3, 'center'],
    resolved: [6, 8, 3, 'center'],
    duration: [0, 0, 46, 'center'],
    sample: [3, 0, 3, 'center'],
} as const;
type Style = keyof typeof styles;
const styleNames = Object.keys(styles) as Style[];

function stylesheet() {
    const fonts = [
        ['24344B', 11, false], ['FFFFFF', 15, true], ['24344B', 11, true], ['52647A', 10, false],
        ['FFFFFF', 10, true], ['4338CA', 11, true], ['0F766E', 11, true],
    ].map(([color, size, bold]) =>
        `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="FF${color}"/><name val="Calibri"/></font>`);
    const fills = ['18263F', 'F1F5F9', '344960', '4845A5', '0F766E', 'EEF2FF', 'E6F7F2'].map((color) =>
        `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`);
    const formats = styleNames.map((style) => {
        const [font, fill, format, align] = styles[style];
        return `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="${styleNames.indexOf(style) >= stylesStart ? 1 : 0}"
            xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1">
            <alignment horizontal="${align}" vertical="center" indent="${align === 'left' ? 1 : 0}" wrapText="1"/>
        </xf>`;
    });
    return `<styleSheet xmlns="${MAIN}">
        <fonts count="${fonts.length}">${fonts.join('')}</fonts>
        <fills count="${fills.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills.join('')}</fills>
        <borders count="2"><border/><border><bottom style="thin"><color rgb="FFE1E7EF"/></bottom></border></borders>
        <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
        <cellXfs count="${formats.length}">${formats.join('')}</cellXfs>
        <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    </styleSheet>`;
}
const stylesStart = styleNames.indexOf('name');

function text(value: string) {
    return value.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
        .replace(/_x(?=[\da-f]{4}_)/gi, '_x005F_x')
        .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const widths = [31, 16, 18, 17, 16, 23, 18, 23, 18];
const columns: Style[] = ['name', 'active', 'count', 'count', 'resolved', 'duration', 'sample', 'duration', 'sample'];
function row(index: number, height: number, values: Sheet['rows'][number], formats: readonly Style[]) {
    const cells = values.map((value, i) => {
        const style = formats[i];
        const cell = `<c r="${String.fromCharCode(65 + i)}${index}" s="${styleNames.indexOf(style)}"`;
        if (value === null) return cell + '/>';
        if (typeof value === 'string') return cell + ` t="inlineStr"><is><t xml:space="preserve">${text(value)}</t></is></c>`;
        return cell + `><v>${style === 'duration' ? value / 86400 : value}</v></c>`;
    });
    return `<row r="${index}" ht="${height}" customHeight="1">${cells.join('')}</row>`;
}

export function agentWorkbook({ title, scope, note, headers, rows }: Sheet) {
    const last = 4 + rows.length;
    const sheet = `<worksheet xmlns="${MAIN}">
        <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
        <dimension ref="A1:I${last}"/>
        <sheetViews><sheetView workbookViewId="0" showGridLines="0">
            <pane xSplit="1" ySplit="4" topLeftCell="B5" activePane="bottomRight" state="frozen"/>
            <selection pane="bottomRight" activeCell="B5" sqref="B5"/>
        </sheetView></sheetViews>
        <cols>${widths.map((width, i) => `<col min="${i+1}" max="${i+1}" width="${width}" customWidth="1"/>`).join('')}</cols>
        <sheetData>
            ${row(1, 34, [title], ['title'])}
            ${row(2, 23, [scope], ['scope'])}
            ${row(3, 21, [note], ['note'])}
            ${row(4, 48, headers, columns.map((col) => col === 'active' ? 'activeHeader' : col === 'resolved' ? 'resolvedHeader' : 'header'))}
            ${rows.map((values, i) => row(i + 5, 24, values, columns)).join('')}
        </sheetData>
        <autoFilter ref="A4:I${last}"/>
        <mergeCells count="3"><mergeCell ref="A1:I1"/><mergeCell ref="A2:I2"/><mergeCell ref="A3:I3"/></mergeCells>
        <pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
    </worksheet>`;
    const files = { ...parts, 'xl/styles.xml': stylesheet(), 'xl/worksheets/sheet1.xml': sheet };
    return zipSync(Object.fromEntries(Object.entries(files).map(([name, content]) => [name, strToU8(content)])), { level: 2 });
}
