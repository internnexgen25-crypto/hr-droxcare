"use client";

import type { EmployeeDocumentType } from "@/lib/types";

export const MAX_DOCUMENTS_PER_EMPLOYEE = 5;

export const DOCUMENT_TYPE_LABELS: Record<EmployeeDocumentType, string> = {
  aadhaar: "Aadhaar Card",
  pan: "PAN Card",
  bankCopy: "Bank Details Copy / Cancelled Cheque",
  other: "Other KYC Document",
};

export const MAX_DOCUMENT_DATAURL_CHARS = 720_000; // Fits safely inside Firestore 1MB document limit

/**
 * Reads a user-selected document (image or PDF). Raster images are resized/compressed
 * on an offscreen canvas so high-resolution phone scans upload reliably within Firestore limits.
 */
export async function prepareDocumentForUpload(file: File): Promise<{
  fileName: string;
  mimeType: string;
  fileSize: number;
  dataUrl: string;
}> {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  const isImage = file.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(file.name);

  if (!isPdf && !isImage) {
    throw new Error("Only PDF, JPG, PNG, or WEBP files are supported.");
  }

  if (isPdf) {
    if (file.size > 520_000) {
      throw new Error("PDF file is larger than 500 KB. Please upload a compressed PDF or clear photo/scan (JPG/PNG).");
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("Could not read PDF file."));
      reader.readAsDataURL(file);
    });
    return {
      fileName: file.name,
      mimeType: "application/pdf",
      fileSize: file.size,
      dataUrl,
    };
  }

  // Image: compress cleanly to readable JPEG max 1400px longest side
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1400;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Canvas unavailable for image optimization."));
          return;
        }
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let out = canvas.toDataURL("image/jpeg", 0.82);
        if (out.length > MAX_DOCUMENT_DATAURL_CHARS) {
          out = canvas.toDataURL("image/jpeg", 0.65);
        }
        resolve(out);
      };
      img.onerror = () => reject(new Error("Could not decode selected image."));
      img.src = String(reader.result || "");
    };
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.readAsDataURL(file);
  });

  if (dataUrl.length > MAX_DOCUMENT_DATAURL_CHARS) {
    throw new Error("Image remains too large after compression. Please choose a smaller file.");
  }

  const approxBytes = Math.round((dataUrl.length * 3) / 4);
  return {
    fileName: file.name.replace(/\.[^.]+$/, "") + ".jpg",
    mimeType: "image/jpeg",
    fileSize: approxBytes,
    dataUrl,
  };
}
