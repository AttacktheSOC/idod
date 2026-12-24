module.exports = function (eleventyConfig) {
  eleventyConfig.addPassthroughCopy("src/assets");
  eleventyConfig.addPassthroughCopy("src/CNAME");
  eleventyConfig.addPassthroughCopy("src/favicon.ico");

  // "2026-12-24" -> "24 December 2026". Read as UTC so it never slips a day.
  eleventyConfig.addFilter("longDate", (iso) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    })
  );

  return {
    dir: { input: "src", output: "_site", includes: "_includes", data: "_data" },
  };
};
