"use strict";

interface IExtensionMetadataRecord {
  galleryApiUrl?: string;
  id?: string;
  downloadUrl?: string;
  publisherId?: string;
  publisherDisplayName?: string;
  date?: string;
}

interface IExtensionRecord extends IExtensionMetadataRecord {
  metadata?: IExtensionMetadataRecord;
  meta?: IExtensionMetadataRecord;
  name?: string;
  publisher?: string;
  version?: string;
  disabled?: boolean;
}

export class ExtensionInformation {
  public static fromJSON(text: string) {
    try {
      const obj = JSON.parse(text) as IExtensionRecord;
      const item = ExtensionInformation.fromRecord(obj);
      if (!item.name || !item.publisher) {
        throw new Error("Extension information is missing name or publisher");
      }
      return item;
    } catch (err) {
      throw new Error(err);
    }
  }

  public static fromJSONList(text: string) {
    const extList: ExtensionInformation[] = [];
    try {
      const list = JSON.parse(text) as IExtensionRecord[];
      if (!Array.isArray(list)) {
        throw new Error("Extension list must be an array");
      }

      list.forEach(obj => {
        const item = ExtensionInformation.fromRecord(obj);
        if (item.name && item.publisher && item.name !== "code-settings-sync") {
          extList.push(item);
        }
      });
    } catch (err) {
      throw new Error(err);
    }

    return extList;
  }

  private static fromRecord(obj: IExtensionRecord) {
    const source = obj || {};
    const metaSource = source.metadata || source.meta || {};
    const meta = new ExtensionMetadata(
      metaSource.galleryApiUrl || source.galleryApiUrl || "",
      metaSource.id || source.id || "",
      metaSource.downloadUrl || source.downloadUrl || "",
      metaSource.publisherId || source.publisherId || "",
      metaSource.publisherDisplayName ||
        source.publisherDisplayName ||
        source.publisher ||
        "",
      metaSource.date || source.date || ""
    );
    const item = new ExtensionInformation();
    item.metadata = meta;
    item.name = source.name || "";
    item.publisher = source.publisher || "";
    item.version = source.version || "";
    item.disabled =
      typeof source.disabled === "boolean" ? source.disabled : undefined;
    return item;
  }

  public metadata: ExtensionMetadata;
  public name: string;
  public version: string;
  public publisher: string;
  public disabled?: boolean;
}

export class ExtensionMetadata {
  constructor(
    public galleryApiUrl: string,
    public id: string,
    public downloadUrl: string,
    public publisherId: string,
    public publisherDisplayName: string,
    public date: string
  ) {}
}
