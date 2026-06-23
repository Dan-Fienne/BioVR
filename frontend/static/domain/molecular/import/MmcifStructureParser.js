import {
  BondProvenance,
  ImportDiagnosticCode,
  SecondaryStructureType,
  SourceRecordType,
} from "../MolecularConstants.js";
import { StructureImportError } from "../MolecularErrors.js";
import { StructureAssembler } from "./StructureAssembler.js";
import {
  cleanValue,
  inferElement,
  normalizeAltLocation,
  parseFiniteFloat,
  parseInteger,
} from "./ImportUtilities.js";

function normalizeTag(value) {
  return String(value ?? "").trim().toLowerCase();
}

function tokenize(text, limits, diagnostics) {
  const tokens = [];
  let index = 0;
  let line = 1;
  let atLineStart = true;
  const push = (value, tokenLine, quoted = false) => {
    if (value.length > limits.maximumTokenLength) {
      diagnostics.fatal(ImportDiagnosticCode.TOKEN_TOO_LONG, "mmCIF token exceeds the configured length limit", {
        lineNumber: tokenLine,
        details: { tokenLength: value.length, maximumTokenLength: limits.maximumTokenLength },
      });
      throw new StructureImportError(
        ImportDiagnosticCode.TOKEN_TOO_LONG,
        "mmCIF token exceeds the configured length limit",
        diagnostics.list(),
      );
    }
    if (tokens.length >= limits.maximumTokens) {
      diagnostics.fatal(ImportDiagnosticCode.TOO_MANY_TOKENS, "mmCIF input exceeds the configured token limit", {
        lineNumber: tokenLine,
        details: { maximumTokens: limits.maximumTokens },
      });
      throw new StructureImportError(
        ImportDiagnosticCode.TOO_MANY_TOKENS,
        "mmCIF input exceeds the configured token limit",
        diagnostics.list(),
      );
    }
    tokens.push(Object.freeze({ value, line: tokenLine, quoted }));
  };

  while (index < text.length) {
    const character = text[index];
    if (character === "\r") {
      index += 1;
      if (text[index] === "\n") index += 1;
      line += 1;
      atLineStart = true;
      continue;
    }
    if (character === "\n") {
      index += 1;
      line += 1;
      atLineStart = true;
      continue;
    }
    if (/\s/.test(character)) {
      index += 1;
      atLineStart = false;
      continue;
    }
    if (character === "#") {
      while (index < text.length && !["\r", "\n"].includes(text[index])) index += 1;
      continue;
    }
    const tokenLine = line;
    if (character === ";" && atLineStart) {
      index += 1;
      if (text[index] === "\r") {
        index += 1;
        if (text[index] === "\n") index += 1;
        line += 1;
      } else if (text[index] === "\n") {
        index += 1;
        line += 1;
      }
      const start = index;
      let end = text.length;
      let foundTerminator = false;
      while (index < text.length) {
        const isLineStart = index === 0 || text[index - 1] === "\n" || text[index - 1] === "\r";
        if (isLineStart && text[index] === ";") {
          end = index;
          foundTerminator = true;
          index += 1;
          while (index < text.length && !["\r", "\n"].includes(text[index])) index += 1;
          break;
        }
        if (text[index] === "\n") line += 1;
        index += 1;
      }
      if (!foundTerminator) {
        diagnostics.error(ImportDiagnosticCode.MALFORMED_LOOP, "Unterminated mmCIF semicolon text field", {
          lineNumber: tokenLine,
          recoverable: true,
        });
      }
      push(text.slice(start, end).replace(/[\r\n]+$/, ""), tokenLine);
      atLineStart = false;
      continue;
    }
    if (character === "'" || character === '"') {
      const quote = character;
      index += 1;
      const start = index;
      while (index < text.length) {
        if (text[index] === quote && (index + 1 === text.length || /\s/.test(text[index + 1]))) break;
        if (text[index] === "\n") line += 1;
        index += 1;
      }
      push(text.slice(start, index), tokenLine, true);
      if (index < text.length) index += 1;
      atLineStart = false;
      continue;
    }
    const start = index;
    while (index < text.length && !/\s/.test(text[index]) && text[index] !== "#") index += 1;
    push(text.slice(start, index), tokenLine);
    atLineStart = false;
  }
  return tokens;
}

function parseBlocks(tokens, diagnostics) {
  const blocks = [];
  let current = { id: "anonymous", items: new Map(), loops: [] };
  const commit = () => {
    if (current.items.size > 0 || current.loops.length > 0 || current.id !== "anonymous") blocks.push(current);
  };
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    const lower = token.value.toLowerCase();
    if (!token.quoted && lower.startsWith("data_")) {
      commit();
      current = { id: token.value.slice(5) || "anonymous", items: new Map(), loops: [] };
      index += 1;
      continue;
    }
    if (!token.quoted && lower === "loop_") {
      index += 1;
      const tags = [];
      while (index < tokens.length && !tokens[index].quoted && tokens[index].value.startsWith("_")) {
        tags.push(tokens[index]);
        index += 1;
      }
      if (tags.length === 0) {
        diagnostics.error(ImportDiagnosticCode.MALFORMED_LOOP, "mmCIF loop has no tags", {
          lineNumber: token.line,
        });
        continue;
      }
      const values = [];
      while (index < tokens.length) {
        const value = tokens[index].value;
        const valueLower = value.toLowerCase();
        if (!tokens[index].quoted && (value.startsWith("_") || valueLower === "loop_" || valueLower.startsWith("data_") || valueLower.startsWith("save_"))) break;
        values.push(tokens[index]);
        index += 1;
      }
      const width = tags.length;
      if (values.length % width !== 0) {
        diagnostics.error(ImportDiagnosticCode.MALFORMED_LOOP, "mmCIF loop value count is not divisible by tag count", {
          lineNumber: token.line,
          details: { tagCount: width, valueCount: values.length },
        });
      }
      const completeLength = values.length - (values.length % width);
      const rows = [];
      for (let valueIndex = 0; valueIndex < completeLength; valueIndex += width) {
        rows.push(values.slice(valueIndex, valueIndex + width));
      }
      current.loops.push({ tags, rows, line: token.line });
      continue;
    }
    if (!token.quoted && token.value.startsWith("_")) {
      const value = tokens[index + 1];
      if (!value) {
        diagnostics.error(ImportDiagnosticCode.MALFORMED_LOOP, "mmCIF item is missing a value", {
          lineNumber: token.line,
          details: { tag: token.value },
        });
        index += 1;
        continue;
      }
      current.items.set(normalizeTag(token.value), value);
      index += 2;
      continue;
    }
    index += 1;
  }
  commit();
  return blocks;
}

function loopCategory(loop) {
  const tag = normalizeTag(loop.tags[0]?.value);
  const match = tag.match(/^_([^.]*)\./);
  return match?.[1] ?? "";
}

function tagIndexes(loop) {
  return new Map(loop.tags.map((token, index) => [normalizeTag(token.value), index]));
}

function firstIndex(indexes, names) {
  for (const name of names) {
    const index = indexes.get(normalizeTag(name));
    if (index != null) return index;
  }
  return -1;
}

function valueAt(row, index, fallback = "") {
  return index < 0 ? fallback : cleanValue(row[index]?.value, fallback);
}

function lineAt(row, index, fallback) {
  return index < 0 ? fallback : row[index]?.line ?? fallback;
}

function findLoop(block, category) {
  return block.loops.find((loop) => loopCategory(loop) === category) ?? null;
}

function buildEntityPolymerMap(block) {
  const entityTypes = new Map();
  const entityLoop = findLoop(block, "entity_poly");
  if (entityLoop) {
    const indexes = tagIndexes(entityLoop);
    const idIndex = firstIndex(indexes, ["_entity_poly.entity_id"]);
    const typeIndex = firstIndex(indexes, ["_entity_poly.type"]);
    for (const row of entityLoop.rows) {
      const entityId = valueAt(row, idIndex);
      const type = valueAt(row, typeIndex);
      if (entityId) entityTypes.set(entityId, type);
    }
  }
  const asymToType = new Map();
  const asymLoop = findLoop(block, "struct_asym");
  if (asymLoop) {
    const indexes = tagIndexes(asymLoop);
    const idIndex = firstIndex(indexes, ["_struct_asym.id"]);
    const entityIndex = firstIndex(indexes, ["_struct_asym.entity_id"]);
    for (const row of asymLoop.rows) {
      const asymId = valueAt(row, idIndex);
      const entityId = valueAt(row, entityIndex);
      if (asymId) asymToType.set(asymId, entityTypes.get(entityId) ?? "");
    }
  }
  return asymToType;
}

/** Independent mmCIF tokenizer and category reader. */
export class MmcifStructureParser {
  parse(text, { documentId, diagnostics, limits, sourceName, byteLength, inferConservativeBonds = true }) {
    const lines = text.split(/\r\n|\n|\r/);
    if (lines.length > limits.maximumLines) {
      diagnostics.fatal(ImportDiagnosticCode.TOO_MANY_LINES, "mmCIF input exceeds the configured line limit", {
        details: { lineCount: lines.length, maximumLines: limits.maximumLines },
      });
      throw new StructureImportError(
        ImportDiagnosticCode.TOO_MANY_LINES,
        "mmCIF input exceeds the configured line limit",
        diagnostics.list(),
      );
    }
    const oversizedLineIndex = lines.findIndex((line) => line.length > limits.maximumLineLength);
    if (oversizedLineIndex >= 0) {
      diagnostics.fatal(ImportDiagnosticCode.LINE_TOO_LONG, "mmCIF line exceeds the configured length limit", {
        lineNumber: oversizedLineIndex + 1,
        details: {
          lineLength: lines[oversizedLineIndex].length,
          maximumLineLength: limits.maximumLineLength,
        },
      });
      throw new StructureImportError(
        ImportDiagnosticCode.LINE_TOO_LONG,
        "mmCIF line exceeds the configured length limit",
        diagnostics.list(),
      );
    }
    const tokens = tokenize(text, limits, diagnostics);
    const blocks = parseBlocks(tokens, diagnostics);
    const atomBlocks = blocks.filter((block) => findLoop(block, "atom_site"));
    if (atomBlocks.length === 0) {
      diagnostics.fatal(ImportDiagnosticCode.MISSING_ATOM_SITE, "mmCIF input does not contain an atom_site loop");
      throw new StructureImportError(
        ImportDiagnosticCode.MISSING_ATOM_SITE,
        "mmCIF input does not contain an atom_site loop",
        diagnostics.list(),
      );
    }
    if (blocks.length > 1) {
      diagnostics.warning(ImportDiagnosticCode.MULTIPLE_DATA_BLOCKS, "Multiple mmCIF data blocks were found; the first block containing atom_site was imported", {
        details: { blockIds: blocks.map((block) => block.id), selectedBlockId: atomBlocks[0].id },
      });
    }
    const block = atomBlocks[0];
    const metadata = {
      dataBlockId: block.id,
      pdbId: cleanValue(block.items.get("_entry.id")?.value, block.id).toUpperCase(),
      title: cleanValue(block.items.get("_struct.title")?.value, "").slice(0, limits.maximumMetadataCharacters),
      experimentalMethod: cleanValue(block.items.get("_exptl.method")?.value, "").slice(0, limits.maximumMetadataCharacters),
    };
    const assembler = new StructureAssembler({
      documentId,
      metadata,
      diagnostics,
      limits,
      inferConservativeBonds,
      provenance: {
        format: "mmcif",
        sourceName,
        parser: "provr-mmcif-v1",
        byteLength,
        dataBlockId: block.id,
      },
    });
    const atomLoop = findLoop(block, "atom_site");
    const modelOrdinalMap = this.#parseAtomSite(atomLoop, block, assembler, diagnostics);
    this.#parseStructConn(findLoop(block, "struct_conn"), assembler, modelOrdinalMap);
    this.#parseChemCompBond(findLoop(block, "chem_comp_bond"), assembler);
    this.#parseSecondary(findLoop(block, "struct_conf"), assembler, SecondaryStructureType.HELIX);
    this.#parseSecondary(findLoop(block, "struct_sheet_range"), assembler, SecondaryStructureType.SHEET);
    return { metadata, assembler };
  }

  #parseAtomSite(loop, block, assembler, diagnostics) {
    const indexes = tagIndexes(loop);
    const column = (names) => firstIndex(indexes, names);
    const positions = {
      group: column(["_atom_site.group_pdb"]),
      id: column(["_atom_site.id"]),
      element: column(["_atom_site.type_symbol"]),
      labelAtom: column(["_atom_site.label_atom_id"]),
      authAtom: column(["_atom_site.auth_atom_id"]),
      alt: column(["_atom_site.label_alt_id", "_atom_site.pdbx_pdb_alt_id"]),
      labelComp: column(["_atom_site.label_comp_id"]),
      authComp: column(["_atom_site.auth_comp_id"]),
      labelAsym: column(["_atom_site.label_asym_id"]),
      authAsym: column(["_atom_site.auth_asym_id"]),
      labelSeq: column(["_atom_site.label_seq_id"]),
      authSeq: column(["_atom_site.auth_seq_id"]),
      insertion: column(["_atom_site.pdbx_pdb_ins_code"]),
      x: column(["_atom_site.cartn_x"]),
      y: column(["_atom_site.cartn_y"]),
      z: column(["_atom_site.cartn_z"]),
      occupancy: column(["_atom_site.occupancy"]),
      bFactor: column(["_atom_site.b_iso_or_equiv"]),
      model: column(["_atom_site.pdbx_pdb_model_num"]),
      charge: column(["_atom_site.pdbx_formal_charge"]),
    };
    if ([positions.x, positions.y, positions.z].some((index) => index < 0)) {
      diagnostics.fatal(ImportDiagnosticCode.MISSING_COORDINATE_COLUMN, "atom_site is missing one or more Cartesian coordinate columns");
      throw new StructureImportError(
        ImportDiagnosticCode.MISSING_COORDINATE_COLUMN,
        "atom_site is missing one or more Cartesian coordinate columns",
        diagnostics.list(),
      );
    }
    const modelOrdinals = new Map();
    const componentOrdinals = new Map();
    const asymPolymerType = buildEntityPolymerMap(block);
    let atomOrdinal = 0;
    let generatedComponentOrdinal = 0;

    for (const row of loop.rows) {
      atomOrdinal += 1;
      const sourceModelNumber = parseInteger(valueAt(row, positions.model, "1")) ?? 1;
      if (!modelOrdinals.has(sourceModelNumber)) modelOrdinals.set(sourceModelNumber, modelOrdinals.size + 1);
      const modelOrdinal = modelOrdinals.get(sourceModelNumber);
      const lineNumber = lineAt(row, positions.id, loop.line);
      const x = parseFiniteFloat(valueAt(row, positions.x));
      const y = parseFiniteFloat(valueAt(row, positions.y));
      const z = parseFiniteFloat(valueAt(row, positions.z));
      if ([x, y, z].some((value) => value == null)) {
        diagnostics.error(ImportDiagnosticCode.INVALID_COORDINATE, "mmCIF atom_site row contains an invalid coordinate", {
          lineNumber,
          recordType: "atom_site",
          modelOrdinal,
          field: "Cartn_x/Cartn_y/Cartn_z",
        });
        continue;
      }
      const serial = parseInteger(valueAt(row, positions.id));
      const labelAtomId = valueAt(row, positions.labelAtom);
      const authAtomId = valueAt(row, positions.authAtom);
      const atomName = authAtomId || labelAtomId || `X${atomOrdinal}`;
      const labelCompId = valueAt(row, positions.labelComp).toUpperCase();
      const authCompId = valueAt(row, positions.authComp).toUpperCase();
      const residueName = authCompId || labelCompId || "UNK";
      const labelAsymId = valueAt(row, positions.labelAsym);
      const authAsymId = valueAt(row, positions.authAsym);
      const labelSeqId = parseInteger(valueAt(row, positions.labelSeq));
      const authSeqId = parseInteger(valueAt(row, positions.authSeq));
      const insertionCode = valueAt(row, positions.insertion);
      const componentKey = `${modelOrdinal}|${labelAsymId}|${authAsymId}|${labelSeqId ?? ""}|${authSeqId ?? ""}|${insertionCode}|${residueName}`;
      if (!componentOrdinals.has(componentKey)) {
        generatedComponentOrdinal += 1;
        componentOrdinals.set(componentKey, generatedComponentOrdinal);
      }
      const recordType = valueAt(row, positions.group, "ATOM").toUpperCase() === "HETATM" ? "HETATM" : "ATOM";
      const occupancy = parseFiniteFloat(valueAt(row, positions.occupancy));
      const bFactor = parseFiniteFloat(valueAt(row, positions.bFactor));
      const altLoc = normalizeAltLocation(valueAt(row, positions.alt));
      const sourceRecordType = SourceRecordType.MMCIF_ATOM_SITE;
      const element = inferElement({
        explicitElement: valueAt(row, positions.element),
        atomName,
        sourceRecordType,
        recordType,
        residueName,
        diagnostics,
        location: { lineNumber, recordType: "atom_site", modelOrdinal },
      });
      assembler.addAtomCandidate({
        modelOrdinal,
        sourceModelNumber,
        sourceOrdinal: atomOrdinal,
        lineNumber,
        recordType,
        sourceRecordType,
        serial,
        atomName,
        authAtomId,
        labelAtomId,
        altLoc,
        residueName,
        authCompId,
        labelCompId,
        chainId: authAsymId || labelAsymId,
        authAsymId,
        labelAsymId,
        authSeqId,
        labelSeqId,
        insertionCode,
        componentKey,
        componentOrdinal: componentOrdinals.get(componentKey),
        x,
        y,
        z,
        occupancy: occupancy ?? 1,
        bFactor: bFactor ?? 0,
        element,
        formalCharge: valueAt(row, positions.charge),
        entityPolymerType: asymPolymerType.get(labelAsymId) ?? "",
        altGroupKey: `${modelOrdinal}|${labelAsymId}|${authAsymId}|${labelSeqId ?? authSeqId ?? componentOrdinals.get(componentKey)}|${insertionCode}|${residueName}|${atomName}`,
      });
    }
    return modelOrdinals;
  }

  #parseStructConn(loop, assembler, modelOrdinalMap) {
    if (!loop) return;
    const indexes = tagIndexes(loop);
    const index = (names) => firstIndex(indexes, names);
    const positions = {
      type: index(["_struct_conn.conn_type_id"]),
      p1LabelAsym: index(["_struct_conn.ptnr1_label_asym_id"]),
      p1AuthAsym: index(["_struct_conn.ptnr1_auth_asym_id"]),
      p1LabelSeq: index(["_struct_conn.ptnr1_label_seq_id"]),
      p1AuthSeq: index(["_struct_conn.ptnr1_auth_seq_id"]),
      p1LabelAtom: index(["_struct_conn.ptnr1_label_atom_id"]),
      p1AuthAtom: index(["_struct_conn.ptnr1_auth_atom_id"]),
      p1Insertion: index(["_struct_conn.pdbx_ptnr1_pdb_ins_code"]),
      p2LabelAsym: index(["_struct_conn.ptnr2_label_asym_id"]),
      p2AuthAsym: index(["_struct_conn.ptnr2_auth_asym_id"]),
      p2LabelSeq: index(["_struct_conn.ptnr2_label_seq_id"]),
      p2AuthSeq: index(["_struct_conn.ptnr2_auth_seq_id"]),
      p2LabelAtom: index(["_struct_conn.ptnr2_label_atom_id"]),
      p2AuthAtom: index(["_struct_conn.ptnr2_auth_atom_id"]),
      p2Insertion: index(["_struct_conn.pdbx_ptnr2_pdb_ins_code"]),
      order: index(["_struct_conn.pdbx_value_order"]),
      model: index(["_struct_conn.pdbx_ptnr1_pdb_model_num"]),
    };
    const bondOrder = (value) => ({ sing: 1, doub: 2, trip: 3, arom: 1.5 }[String(value).toLowerCase()] ?? 1);
    for (const row of loop.rows) {
      const sourceModelNumber = parseInteger(valueAt(row, positions.model));
      const modelOrdinal = sourceModelNumber == null
        ? null
        : modelOrdinalMap.get(sourceModelNumber) ?? null;
      assembler.addBondReference({
        modelOrdinal,
        left: {
          labelAsymId: valueAt(row, positions.p1LabelAsym),
          authAsymId: valueAt(row, positions.p1AuthAsym),
          labelSeqId: parseInteger(valueAt(row, positions.p1LabelSeq)),
          authSeqId: parseInteger(valueAt(row, positions.p1AuthSeq)),
          labelAtomId: valueAt(row, positions.p1LabelAtom),
          authAtomId: valueAt(row, positions.p1AuthAtom),
          insertionCode: valueAt(row, positions.p1Insertion),
        },
        right: {
          labelAsymId: valueAt(row, positions.p2LabelAsym),
          authAsymId: valueAt(row, positions.p2AuthAsym),
          labelSeqId: parseInteger(valueAt(row, positions.p2LabelSeq)),
          authSeqId: parseInteger(valueAt(row, positions.p2AuthSeq)),
          labelAtomId: valueAt(row, positions.p2LabelAtom),
          authAtomId: valueAt(row, positions.p2AuthAtom),
          insertionCode: valueAt(row, positions.p2Insertion),
        },
        provenance: BondProvenance.MMCIF_STRUCT_CONN,
        order: bondOrder(valueAt(row, positions.order)),
        lineNumber: row[0]?.line ?? loop.line,
        recordType: valueAt(row, positions.type, "struct_conn"),
      });
    }
  }


  #parseChemCompBond(loop, assembler) {
    if (!loop) return;
    const indexes = tagIndexes(loop);
    const componentIndex = firstIndex(indexes, ["_chem_comp_bond.comp_id"]);
    const atomAIndex = firstIndex(indexes, ["_chem_comp_bond.atom_id_1"]);
    const atomBIndex = firstIndex(indexes, ["_chem_comp_bond.atom_id_2"]);
    const orderIndex = firstIndex(indexes, ["_chem_comp_bond.value_order"]);
    if (componentIndex < 0 || atomAIndex < 0 || atomBIndex < 0) return;
    const bondOrder = (value) => ({ sing: 1, doub: 2, trip: 3, arom: 1.5 }[String(value).toLowerCase()] ?? 1);
    for (const row of loop.rows) {
      const componentName = valueAt(row, componentIndex).toUpperCase();
      const atomAName = valueAt(row, atomAIndex);
      const atomBName = valueAt(row, atomBIndex);
      if (!componentName || !atomAName || !atomBName) continue;
      assembler.addComponentBondTemplate({
        componentName,
        atomAName,
        atomBName,
        order: bondOrder(valueAt(row, orderIndex)),
        lineNumber: row[0]?.line ?? loop.line,
      });
    }
  }

  #parseSecondary(loop, assembler, type) {
    if (!loop) return;
    const indexes = tagIndexes(loop);
    const index = (names) => firstIndex(indexes, names);
    const positions = {
      type: index(["_struct_conf.conf_type_id"]),
      beginChain: index(["_struct_conf.beg_auth_asym_id", "_struct_conf.beg_label_asym_id", "_struct_sheet_range.beg_auth_asym_id", "_struct_sheet_range.beg_label_asym_id"]),
      beginSequence: index(["_struct_conf.beg_auth_seq_id", "_struct_conf.beg_label_seq_id", "_struct_sheet_range.beg_auth_seq_id", "_struct_sheet_range.beg_label_seq_id"]),
      beginInsertion: index(["_struct_conf.pdbx_beg_pdb_ins_code", "_struct_sheet_range.pdbx_beg_pdb_ins_code"]),
      endChain: index(["_struct_conf.end_auth_asym_id", "_struct_conf.end_label_asym_id", "_struct_sheet_range.end_auth_asym_id", "_struct_sheet_range.end_label_asym_id"]),
      endSequence: index(["_struct_conf.end_auth_seq_id", "_struct_conf.end_label_seq_id", "_struct_sheet_range.end_auth_seq_id", "_struct_sheet_range.end_label_seq_id"]),
      endInsertion: index(["_struct_conf.pdbx_end_pdb_ins_code", "_struct_sheet_range.pdbx_end_pdb_ins_code"]),
      id: index(["_struct_conf.id", "_struct_sheet_range.id"]),
    };
    for (const row of loop.rows) {
      if (type === SecondaryStructureType.HELIX) {
        const confType = valueAt(row, positions.type).toUpperCase();
        if (confType && !confType.includes("HELX") && !confType.includes("HELIX")) continue;
      }
      const startSequence = parseInteger(valueAt(row, positions.beginSequence));
      const endSequence = parseInteger(valueAt(row, positions.endSequence));
      if (startSequence == null || endSequence == null) continue;
      assembler.addSecondaryRange({
        modelOrdinal: null,
        type,
        chainId: valueAt(row, positions.beginChain) || valueAt(row, positions.endChain),
        startSequence,
        startInsertion: valueAt(row, positions.beginInsertion),
        endSequence,
        endInsertion: valueAt(row, positions.endInsertion),
        sourceId: valueAt(row, positions.id),
        lineNumber: row[0]?.line ?? loop.line,
        recordType: loopCategory(loop),
      });
    }
  }
}
